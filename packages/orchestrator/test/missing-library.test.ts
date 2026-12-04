import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { LeanChecker } from "@seshat/core";
import { type Fetch, leanSearchFactory } from "@seshat/lean-search";
import { type HostProfile, leanCheckImplementation, loadCatalog, Registry } from "@seshat/registry";
import { REPO_ROOT, type RunOptions } from "../src/index.ts";
import { MissingLibraryWatch } from "../src/missing-library.ts";
import { check, DemoLean, demoRun, ofType, proofOf, say } from "./m0-helpers.ts";
import { consortium, ended } from "./turns-helpers.ts";

/**
 * A library piece is missing (plan change IS7, Ruling 49, documentation/scheduler.md, "Impasses"): the same unknown identifier or missing
 * instance in three sessions, with no `lean.search` hit, is a `missing_library` impasse. The problem stops spending on its provers, and when the
 * library builder can read it the gap is recorded for the builder. Evidence only: no claim's status changes.
 */

const unknown = (name: string) => `unknown identifier '${name}'`;

const catalog = loadCatalog(join(REPO_ROOT, "capabilities"));

/** A host that offers both Lean and lean.search, whose search answers every query with no declaration: the library has nothing for a name. */
function searchRegistry(): (lean: LeanChecker) => RunOptions["registry"] {
  const fetchFake: Fetch = async () => new Response("[]", { status: 200 });
  return (lean) => {
    const host: HostProfile = {
      host: "test",
      capabilities: {
        "lean.check": { use: ["kimina"] },
        "lean.search": { use: ["search"], settings: { search: { allowedHosts: ["search.example"], remoteUrl: "https://search.example/api" } } },
      },
    };
    return (journal, blobs) =>
      new Registry({
        catalog,
        host,
        factories: { kimina: () => leanCheckImplementation(lean), "lean-search": leanSearchFactory({ fetch: fetchFake }) },
        journal,
        blobs,
      });
  };
}

describe("the missing-library watch (IS7)", () => {
  it("counts distinct sessions, raises at the third, and only once", () => {
    const watch = new MissingLibraryWatch({ hit: () => false });
    assert.deepEqual(watch.observe({ attemptId: "a1", messages: [unknown("bad")] }), []);
    assert.deepEqual(watch.observe({ attemptId: "a1", messages: [unknown("bad")] }), [], "the same session twice counts once");
    assert.deepEqual(watch.observe({ attemptId: "a2", messages: [unknown("bad")] }), []);
    const gaps = watch.observe({ attemptId: "a3", messages: [unknown("bad")] });
    assert.equal(gaps.length, 1);
    assert.deepEqual([gaps[0]?.trigger, gaps[0]?.concept, gaps[0]?.count], ["unknown_identifier", "bad", 3]);
    assert.deepEqual(watch.observe({ attemptId: "a4", messages: [unknown("bad")] }), [], "raised once per concept");
  });

  it("counts each name apart, and only a search that proved the absence", () => {
    const watch = new MissingLibraryWatch({ hit: () => false });
    watch.observe({ attemptId: "a1", messages: [unknown("one"), unknown("two")] });
    watch.observe({ attemptId: "a2", messages: [unknown("one"), unknown("two")] });
    assert.deepEqual(watch.observe({ attemptId: "a3", messages: [unknown("one")] }).map((g) => g.concept), ["one"], "two is only at two");
    // A verified hit keeps a name out of the count, at every session.
    const found = new MissingLibraryWatch({ hit: (name) => name === "known" });
    for (const id of ["b1", "b2", "b3"]) assert.deepEqual(found.observe({ attemptId: id, messages: [unknown("known")] }), []);
    // A search that answered "none" (false) counts; one that could not answer (undefined), or no search at all, does not.
    const missing = new MissingLibraryWatch({ hit: () => false });
    for (const id of ["c1", "c2"]) assert.deepEqual(missing.observe({ attemptId: id, messages: [unknown("x")] }), []);
    assert.equal(missing.observe({ attemptId: "c3", messages: [unknown("x")] }).length, 1);
    const unknownAnswer = new MissingLibraryWatch({ hit: () => undefined });
    for (const id of ["d1", "d2", "d3"]) assert.deepEqual(unknownAnswer.observe({ attemptId: id, messages: [unknown("x")] }), [], "no search answer is no stop");
    const noSearch = new MissingLibraryWatch();
    for (const id of ["e1", "e2", "e3"]) assert.deepEqual(noSearch.observe({ attemptId: id, messages: [unknown("x")] }), [], "without lean.search, a guess is not enough");
  });

  it("leaves errors that name nothing out, and drops a message with one found and one missing name as a whole", () => {
    const watch = new MissingLibraryWatch({ hit: (name) => name === "known" });
    for (const id of ["f1", "f2", "f3"]) assert.deepEqual(watch.observe({ attemptId: id, messages: ["unsolved goals\n⊢ False"] }), []);
    for (const id of ["g1", "g2", "g3"]) assert.deepEqual(watch.observe({ attemptId: id, messages: [`${unknown("known")}\n${unknown("gone")}`] }), [], "the found name takes the line out; cost: a missed count, never a wrong stop");
    for (const id of ["h1", "h2"]) assert.deepEqual(watch.observe({ attemptId: id, messages: [unknown("gone")] }), []);
    assert.equal(watch.observe({ attemptId: "h3", messages: [unknown("gone")] }).length, 1, "on its own, the missing name counts");
  });
});

describe("a missing library in a run (IS7)", () => {
  it("stops the problem at the third session with the same unknown name, journals the impasse and the gap, and changes no status", { timeout: 60000 }, async () => {
    const responses = [check("bad"), say("Done."), check("bad"), say("Done."), check("bad"), say("Done."), check("bad"), say("Done.")];
    const { events, faux } = await demoRun({ config: { sessions: 4, leanSearch: true }, registry: searchRegistry(), responses });
    assert.equal(faux.getPendingResponseCount(), 2, "the fourth session's check and its notes were never asked for");
    assert.equal(ofType(events, "attempt.finished").length, 3, "the third session ended the problem; no fourth session ran");
    const impasses = ofType(events, "impasse.detected");
    assert.equal(impasses.length, 1);
    assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["missing_library", "stop_problem"]);
    assert.ok(impasses[0]?.data.evidence.includes("unknown identifier bad in 3 sessions"), JSON.stringify(impasses[0]?.data.evidence));
    assert.ok(impasses[0]?.data.evidence.includes("no lean.search hit for bad"));
    const finished = ofType(events, "problem.finished");
    assert.equal(finished.length, 1);
    assert.equal(finished[0]?.data.outcome, "unsolved");
    assert.match(finished[0]?.data.reason ?? "", /the same missing name bad in 3 sessions, with no lean.search hit: the problem stops spending on provers, and the gap is recorded for the library builder/);
    // The builder's gap is the job it reads between runs.
    const gaps = ofType(events, "node.recorded").filter((e) => e.data.kind === "library_gap");
    assert.equal(gaps.length, 1);
    assert.deepEqual([(gaps[0]?.data.data as { trigger?: string }).trigger, (gaps[0]?.data.data as { concept?: string }).concept], ["unknown_identifier", "bad"]);
    assert.equal(ofType(events, "claim.status_changed").length, 0);
  });

  it("asks the team under consortium: the turn stops at an impasse breakpoint and the problem waits", { timeout: 60000 }, async () => {
    const responses = [check("bad"), say("Done."), check("bad"), say("Done."), check("bad"), say("Done.")];
    const { events } = await demoRun({ config: { sessions: 4, leanSearch: true, consortium: consortium() }, registry: searchRegistry(), responses });
    const turn = ended(events);
    assert.equal(turn.data.reason, "impasse");
    assert.equal(turn.data.breakpoint?.kind, "missing_library");
    const impasses = ofType(events, "impasse.detected");
    assert.equal(impasses.length, 1);
    assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["missing_library", "ask"]);
    assert.equal(ofType(events, "problem.finished").length, 0, "the problem waits for the team; it is not ended");
    assert.equal(ofType(events, "claim.status_changed").length, 0);
  });

  it("does not stop a problem whose three sessions name different unknown identifiers", { timeout: 60000 }, async () => {
    const named = new DemoLean((code) => {
      const name = /bad_(\w+)/.exec(proofOf(code) ?? "")?.[1];
      return name === undefined ? {} : { messages: [{ severity: "error" as const, pos: { line: 1, column: 0 }, text: `unknown identifier '${name}'` }] };
    });
    const responses = [check("bad_one"), say("Done."), check("bad_two"), say("Done."), check("bad_three"), say("Done.")];
    const { events } = await demoRun({ config: { sessions: 3, leanSearch: true }, registry: searchRegistry(), responses, lean: named });
    assert.equal(ofType(events, "impasse.detected").length, 0);
    assert.equal(ofType(events, "problem.finished")[0]?.data.outcome, "unsolved", "the sessions ran out as before, with no missing-library stop");
  });
});
