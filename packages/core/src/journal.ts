import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chainOfJournal, type MemoryChain } from "./chain.ts";
import { DECISION_BACKENDS, DECISION_SITES, decisionSiteProblem } from "./decisions.ts";
import { CHILD_KINDS, type EventBody, type EventDataMap, type EventType, GATE_ACTIONS, GATE_DECIDERS, GATE_SITES, type HarnessEvent, IMPASSE_ACTIONS, IMPASSE_KINDS } from "./events.ts";
import { statementIdV0 } from "./ids.ts";
import { EventLog, readEvents, USER_NAME } from "./log.ts";
import { CONSOLIDATION_ACTOR, CONSOLIDATION_NODE_KINDS, HUMAN_NODE_KINDS, Projection, StaleProjectionError } from "./projection.ts";
import { EPOCH_FIELDS, provenanceProblems } from "./provenance.ts";
import { type EdgeLink, isEdgeKind, LINK_KINDS, NODE_KIND, SITE } from "./records.ts";
import { assertTransition, isEdgeStatus } from "./status.ts";
import {
  acceptanceHolds,
  acceptanceProblems,
  assertTaskTransition,
  budgetProblems,
  describeAcceptance,
  EXTERNAL_BLOCKER,
  isRouteAction,
  isRouteSignalType,
  isTaskKind,
  isTaskStatus,
  TASK_WRITER,
} from "./tasks.ts";

/**
 * The single writer of a run: every fact goes through `emit`, which checks the invariants against
 * the projection, appends to the journal, then updates the projection.
 */
export class Journal {
  readonly log: EventLog;
  readonly projection: Projection;
  /** The earlier journals this run starts on (its `run.started`'s `memoryFrom`), if any. */
  readonly chain: MemoryChain | undefined;
  private readonly unsubscribe: () => void;

  /**
   * Catches the projection up with the journal. Throws `StaleProjectionError` if it cannot, or if it was
   * built on another chain of earlier journals than `chain`.
   */
  constructor(log: EventLog, projection: Projection, chain?: MemoryChain) {
    this.log = log;
    this.projection = projection;
    this.chain = chain;
    if (projection.chainHash() !== chain?.hash) {
      // A projection with no events of its own and no chain takes the chain; any other is of another history.
      if (chain === undefined || projection.chainHash() !== undefined || projection.lastSeq() >= 0) {
        throw new StaleProjectionError("the projection was built on another chain of earlier journals");
      }
      projection.attachChain(chain);
    }
    const seq = projection.lastSeq();
    if (seq > log.length - 1) {
      throw new StaleProjectionError(`projection is at seq ${seq}, journal ends at ${log.length - 1}`);
    }
    if (seq >= 0 || log.length > 0) {
      const events = readEvents(log.path);
      if (seq >= 0 && events[seq]?.hash !== projection.lastHash()) {
        throw new StaleProjectionError(`projection does not match the journal at seq ${seq}`);
      }
      for (const event of events.slice(seq + 1)) projection.apply(event);
    }
    this.unsubscribe = log.onAppend((event) => projection.apply(event));
  }

  /**
   * Opens `<dir>/journal.jsonl` and its projection `<dir>/projection.sqlite`. A projection that
   * lags is caught up; one that does not match is deleted and rebuilt from the journal.
   *
   * `memory` is the chain of earlier journals a new run starts on (`loadMemoryChain`). A journal that
   * already has events reads its own chain from its `run.started`, checked against what it pinned
   * (`MemoryChainError` when an earlier journal is gone or changed).
   */
  static open(dir: string, run: string, options: { durable?: boolean; deferRepair?: boolean; memory?: MemoryChain; user?: string } = {}): Journal {
    const { memory, ...logOptions } = options;
    if (options.user !== undefined && !USER_NAME.test(options.user)) throw new Error(`user ${JSON.stringify(options.user)}: a user is 1 to 64 letters, digits, dots, underscores and dashes`);
    const file = join(dir, "journal.jsonl");
    const chain = memory ?? chainOfJournal(file);
    mkdirSync(dir, { recursive: true });
    const log = EventLog.open(file, { run, ...logOptions });
    const path = join(dir, "projection.sqlite");
    try {
      try {
        return Journal.attach(log, path, chain);
      } catch (error) {
        if (!(error instanceof StaleProjectionError)) throw error;
      }
      for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
      return Journal.attach(log, path, chain);
    } catch (error) {
      log.close();
      throw error;
    }
  }

  private static attach(log: EventLog, path: string, chain: MemoryChain | undefined): Journal {
    const projection = Projection.open(path);
    try {
      return new Journal(log, projection, chain);
    } catch (error) {
      projection.close();
      throw error;
    }
  }

  /** `options.user` is the person the event is on behalf of, when it is not the journal's own (`Journal.open`'s `user`). */
  emit<K extends EventType>(type: K, data: EventDataMap[K], actor: string, options: { user?: string } = {}): Extract<HarnessEvent, { type: K }> {
    this.check({ type, data } as EventBody, actor);
    if (options.user !== undefined && !USER_NAME.test(options.user)) throw new Error(`user ${JSON.stringify(options.user)}: a user is 1 to 64 letters, digits, dots, underscores and dashes`);
    return this.log.append(type, data, actor, options.user);
  }

  private check(event: EventBody, actor: string): void {
    const p = this.projection;
    // A validation of an earlier run in another Lean environment counts for nothing: nothing cites it.
    if (event.type === "claim.status_changed" || event.type === "edge.added" || event.type === "edge.status_changed") {
      const id = event.data.validationId;
      if (id !== undefined && p.earlierValidation(id)) {
        throw new Error(
          `validation ${id} is from an earlier run in another Lean environment: it counts for nothing until its proof passes validate again in this run`,
        );
      }
    }
    switch (event.type) {
      case "claim.created": {
        const d = event.data;
        if (p.claim(d.claimId)) throw new Error(`claim ${d.claimId} already exists`);
        // Edges name claims and nodes by id alone, so the two share one space of ids.
        if (p.node(d.claimId)) throw new Error(`${d.claimId} is already a node`);
        // A claim starts open and reaches every other status through the checked status changes below.
        if (d.status !== "open") throw new Error(`claim ${d.claimId} is created open, not ${String(d.status)}`);
        if (d.kind !== undefined && d.kind !== "formal" && d.kind !== "informal") {
          throw new Error(`claim ${d.claimId} has unknown kind ${String(d.kind)}`);
        }
        if (d.parentId !== undefined && !p.claim(d.parentId)) throw new Error(`unknown parent claim ${d.parentId}`);
        return;
      }
      case "claim.status_changed": {
        const claim = p.claim(event.data.claimId);
        if (!claim) throw new Error(`unknown claim ${event.data.claimId}`);
        if (claim.status !== event.data.from) {
          throw new Error(`claim ${event.data.claimId} is ${claim.status}, not ${event.data.from}`);
        }
        assertTransition(event.data.from, event.data.to);
        // Trust policy: a candidate (`computed`) needs a proof of the claim that passed the fast check.
        if (event.data.to === "computed") {
          const id = event.data.validationId;
          const validation = id === undefined ? undefined : p.validation(id);
          if (!validation || validation.verdict !== "valid") {
            throw new Error(`claim ${event.data.claimId} can become computed only with a valid validation of the claim`);
          }
          if (validation.claim_id !== event.data.claimId) {
            throw new Error(`validation ${id} validates claim ${validation.claim_id}, not ${event.data.claimId}`);
          }
          if (validation.negation) {
            throw new Error(`validation ${id} proves the negation of the claim, so claim ${event.data.claimId} cannot become computed`);
          }
        }
        // Trust policy: only a certified proof (kernel replay) settles a claim: a proof of the claim
        // makes it proved, a proof of its negation makes it refuted.
        if (event.data.to === "proved" || event.data.to === "refuted") {
          const id = event.data.validationId;
          const validation = id === undefined ? undefined : p.validation(id);
          if (!validation || validation.verdict !== "valid" || validation.method !== "kernel_replay") {
            throw new Error(`claim ${event.data.claimId} can become ${event.data.to} only with a certified validation`);
          }
          if (validation.claim_id !== event.data.claimId) {
            throw new Error(`validation ${id} certifies claim ${validation.claim_id}, not ${event.data.claimId}`);
          }
          if (validation.negation !== (event.data.to === "refuted")) {
            const proves = validation.negation ? "the negation of the claim" : "the claim";
            throw new Error(`validation ${id} certifies ${proves}, so claim ${event.data.claimId} cannot become ${event.data.to}`);
          }
        }
        return;
      }
      case "problem.registered":
        if (!p.claim(event.data.claimId)) throw new Error(`unknown claim ${event.data.claimId}`);
        if (p.problem(event.data.problemId)) throw new Error(`problem ${event.data.problemId} is already registered`);
        return;
      case "problem.finished": {
        const problem = p.problem(event.data.problemId);
        if (!problem) throw new Error(`unknown problem ${event.data.problemId}`);
        if (problem.finished_seq !== null) throw new Error(`problem ${event.data.problemId} already finished`);
        if (problem.claim_id !== event.data.claimId) {
          throw new Error(`problem ${event.data.problemId} is about claim ${problem.claim_id}, not ${event.data.claimId}`);
        }
        return;
      }
      case "validation.finished":
        if (!p.claim(event.data.claimId)) throw new Error(`unknown claim ${event.data.claimId}`);
        if (p.validation(event.data.validationId)) throw new Error(`validation ${event.data.validationId} already exists`);
        if (event.data.problemId !== undefined && !p.problem(event.data.problemId)) throw new Error(`unknown problem ${event.data.problemId}`);
        return;
      case "attempt.started": {
        const d = event.data;
        if (!p.claim(d.claimId)) throw new Error(`unknown claim ${d.claimId}`);
        if (p.attempt(d.attemptId)) throw new Error(`attempt ${d.attemptId} already exists`);
        if (d.site !== undefined && !SITE.test(d.site)) throw new Error(`attempt ${d.attemptId}: bad site ${JSON.stringify(d.site)}`);
        this.checkProvenance(`attempt ${d.attemptId}`, d.provenance);
        this.checkDraw(d.attemptId, d.included, d.withheld);
        if (d.settings !== undefined && (typeof d.settings !== "object" || d.settings === null || Array.isArray(d.settings))) {
          throw new Error(`attempt ${d.attemptId}: settings must be an object`);
        }
        if (d.exploration !== undefined && typeof d.exploration !== "boolean") throw new Error(`attempt ${d.attemptId}: exploration must be true or false`);
        if (d.taskId !== undefined) {
          // Work is done inside a running task, for the task's own claim.
          const task = p.task(d.taskId);
          if (!task) throw new Error(`unknown task ${d.taskId}`);
          if (task.status !== "running") throw new Error(`attempt ${d.attemptId} works for task ${d.taskId}, which is ${task.status}, not running`);
          if (task.claim_id !== null && task.claim_id !== d.claimId) {
            throw new Error(`attempt ${d.attemptId} is about claim ${d.claimId}, but task ${d.taskId} is about claim ${task.claim_id}`);
          }
        }
        return;
      }
      case "attempt.charged": {
        const d = event.data;
        const attempt = p.attempt(d.attemptId);
        if (!attempt) throw new Error(`unknown attempt ${d.attemptId}`);
        if (attempt.finished_seq !== null) throw new Error(`attempt ${d.attemptId} already finished`);
        for (const [name, value] of [["usd", d.usd], ["inputTokens", d.inputTokens], ["outputTokens", d.outputTokens]] as const) {
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`attempt ${d.attemptId}: ${name} must be a non-negative number`);
        }
        if (d.retry !== undefined) {
          const r = d.retry;
          if (typeof r !== "object" || r === null || !Number.isInteger(r.retry) || r.retry < 1 || typeof r.error !== "string" || !(r.delayMs >= 0)) {
            throw new Error(`attempt ${d.attemptId}: retry must be { retry: a positive integer, error: a string, delayMs: a non-negative number }`);
          }
        }
        return;
      }
      case "attempt.finished": {
        const attempt = p.attempt(event.data.attemptId);
        if (!attempt) throw new Error(`unknown attempt ${event.data.attemptId}`);
        if (attempt.finished_seq !== null) throw new Error(`attempt ${event.data.attemptId} already finished`);
        return;
      }
      case "lesson.recorded":
        if (!p.attempt(event.data.attemptId)) throw new Error(`unknown attempt ${event.data.attemptId}`);
        this.checkProvenance(`a lesson of attempt ${event.data.attemptId}`, event.data.provenance);
        return;
      case "tool_run.started":
        if (p.toolRun(event.data.toolRunId)) throw new Error(`tool run ${event.data.toolRunId} already exists`);
        return;
      case "tool_run.finished": {
        const run = p.toolRun(event.data.toolRunId);
        if (!run) throw new Error(`unknown tool run ${event.data.toolRunId}`);
        if (run.finished_seq !== null) throw new Error(`tool run ${event.data.toolRunId} already finished`);
        return;
      }
      case "edge.added": {
        const d = event.data;
        if (p.edge(d.edgeId)) throw new Error(`edge ${d.edgeId} already exists`);
        if (!isEdgeKind(d.kind)) throw new Error(`edge ${d.edgeId} has unknown kind ${String(d.kind)}`);
        if (!isEdgeStatus(d.status)) throw new Error(`edge ${d.edgeId} has unknown status ${String(d.status)}`);
        this.checkSigner(`edge ${d.edgeId}`, d.status, actor);
        if (d.to.length === 0) throw new Error(`edge ${d.edgeId} has no target`);
        if (d.kind !== "decomposes_into" && d.to.length !== 1) {
          throw new Error(`a ${d.kind} edge has one target, edge ${d.edgeId} has ${d.to.length}`);
        }
        if (new Set(d.to).size !== d.to.length) throw new Error(`edge ${d.edgeId} names a target twice`);
        if (d.to.includes(d.from)) throw new Error(`edge ${d.edgeId} goes from ${d.from} to itself`);
        for (const id of [d.from, ...d.to]) {
          if (!p.claim(id) && !p.node(id)) throw new Error(`edge ${d.edgeId}: unknown claim or node ${id}`);
        }
        if (d.link !== undefined && !LINK_KINDS.includes(d.kind)) {
          throw new Error(`edge ${d.edgeId}: no lemma checks a ${d.kind} edge, so it has no link`);
        }
        if (d.attemptId !== undefined && !p.attempt(d.attemptId)) throw new Error(`unknown attempt ${d.attemptId}`);
        if (d.toolRunId !== undefined && !p.toolRun(d.toolRunId)) throw new Error(`unknown tool run ${d.toolRunId}`);
        if (d.validationId !== undefined && !p.validation(d.validationId)) throw new Error(`unknown validation ${d.validationId}`);
        if (d.status === "lean_checked") this.checkLink(d.edgeId, d.link, d.validationId);
        return;
      }
      case "edge.status_changed": {
        const d = event.data;
        const edge = p.edge(d.edgeId);
        if (!edge) throw new Error(`unknown edge ${d.edgeId}`);
        if (edge.status !== d.from) throw new Error(`edge ${d.edgeId} is ${edge.status}, not ${d.from}`);
        if (!isEdgeStatus(d.to)) throw new Error(`edge ${d.edgeId}: unknown status ${String(d.to)}`);
        if (d.to === d.from) throw new Error(`edge ${d.edgeId} is already ${d.to}`);
        this.checkSigner(`edge ${d.edgeId}`, d.to, actor);
        if (d.validationId !== undefined && !p.validation(d.validationId)) throw new Error(`unknown validation ${d.validationId}`);
        if (d.to === "lean_checked") {
          const link = edge.link_name === null || edge.link_statement === null ? undefined : { name: edge.link_name, statement: edge.link_statement };
          this.checkLink(d.edgeId, link, d.validationId);
        }
        return;
      }
      case "node.recorded": {
        const d = event.data;
        if (p.node(d.nodeId)) throw new Error(`node ${d.nodeId} already exists`);
        if (p.claim(d.nodeId)) throw new Error(`${d.nodeId} is already a claim`);
        if (!NODE_KIND.test(d.kind)) throw new Error(`node ${d.nodeId}: bad kind ${JSON.stringify(d.kind)}`);
        if (d.claimId !== undefined && !p.claim(d.claimId)) throw new Error(`unknown claim ${d.claimId}`);
        // The research team's answers are a person's: no line or model can write one in a person's name (documentation/human.md).
        if (HUMAN_NODE_KINDS.includes(d.kind) && !actor.startsWith("human:")) {
          throw new Error(`node ${d.nodeId}: a ${d.kind} is the research team's, written by human:NAME, not by ${actor}`);
        }
        if (CONSOLIDATION_NODE_KINDS.includes(d.kind) && actor !== CONSOLIDATION_ACTOR) {
          throw new Error(`node ${d.nodeId}: a ${d.kind} is written by the consolidation pass alone (actor ${CONSOLIDATION_ACTOR}), not by ${actor}`);
        }
        this.checkProvenance(`node ${d.nodeId}`, d.provenance);
        return;
      }
      case "node.updated": {
        const node = p.node(event.data.nodeId);
        if (!node) throw new Error(`unknown node ${event.data.nodeId}`);
        if (CONSOLIDATION_NODE_KINDS.includes(node.kind) && actor !== CONSOLIDATION_ACTOR && actor !== "orchestrator") {
          throw new Error(`node ${event.data.nodeId}: a ${node.kind} is changed by the consolidation pass or the orchestrator, not by ${actor}`);
        }
        // A team's answer is edited by nobody, not even by the person who gave it: they write a new one (documentation/human.md).
        if (HUMAN_NODE_KINDS.includes(node.kind)) {
          throw new Error(`node ${event.data.nodeId}: a ${node.kind} is the research team's and is not edited, ${actor} cannot rewrite it: a person who changes their mind writes a new one`);
        }
        return;
      }
      case "model_call.finished": {
        const d = event.data;
        if (p.modelCall(d.modelCallId)) throw new Error(`model call ${d.modelCallId} already exists`);
        if (d.problemId !== undefined && !p.problem(d.problemId)) throw new Error(`unknown problem ${d.problemId}`);
        if (d.attemptId !== undefined && !p.attempt(d.attemptId)) throw new Error(`unknown attempt ${d.attemptId}`);
        if (d.site !== undefined && !SITE.test(d.site)) throw new Error(`model call ${d.modelCallId}: bad site ${JSON.stringify(d.site)}`);
        return;
      }
      case "decision.made":
        this.onlyOrchestrator(event.type, actor);
        this.checkDecision(event.data);
        return;
      case "budget.gated":
        this.onlyOrchestrator(event.type, actor);
        this.checkGate(event.data);
        return;
      case "run.started":
      case "run.finished":
        return;
      case "run.resumed": {
        this.onlyOrchestrator(event.type, actor);
        const expected = p.resumptions().length + 1;
        if (event.data.resumption !== expected) throw new Error(`this is resumption ${expected} of the run, not ${event.data.resumption}`);
        return;
      }
      case "turn.started": {
        this.onlyOrchestrator(event.type, actor);
        const turns = p.turns();
        if (turns.started !== turns.ended) throw new Error(`turn ${turns.started} has not ended: a turn begins only when the one before has`);
        if (event.data.turn !== turns.started + 1) throw new Error(`this is turn ${turns.started + 1} of the run, not ${event.data.turn}`);
        for (const [name, value] of Object.entries(event.data.limit)) {
          if (typeof value !== "number" || !(value > 0)) throw new Error(`turn ${event.data.turn}: the limit ${name} must be a positive number`);
        }
        return;
      }
      case "turn.deferred":
      case "campaign.started":
      case "campaign.waiting":
      case "campaign.mode_changed":
      case "campaign.dossier":
      case "campaign.stopped":
        this.onlyOrchestrator(event.type, actor);
        return;
      case "turn.ended": {
        this.onlyOrchestrator(event.type, actor);
        const turns = p.turns();
        if (turns.started !== turns.ended + 1) throw new Error("no turn is open: a turn ends once, after it began");
        if (event.data.turn !== turns.started) throw new Error(`turn ${turns.started} is the one that is open, not ${event.data.turn}`);
        if (typeof event.data.reason !== "string" || event.data.reason === "") throw new Error(`turn ${event.data.turn}: a turn ends for a reason`);
        return;
      }
      case "budget.round": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (!Number.isInteger(d.round) || d.round < 0) throw new Error(`budget.round: bad round ${String(d.round)}`);
        if (!(d.capUsd > 0) || !(d.runUsd > 0)) throw new Error(`budget.round ${d.round}: the cap and the run's budget must be positive`);
        if (!Array.isArray(d.problems) || d.problems.length === 0) throw new Error(`budget.round ${d.round}: a round works at least one problem`);
        return;
      }
      case "problem.parked": {
        this.onlyOrchestrator(event.type, actor);
        if (!p.problem(event.data.problemId)) throw new Error(`unknown problem ${event.data.problemId}`);
        return;
      }
      case "impasse.detected": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (!p.problem(d.problemId)) throw new Error(`unknown problem ${d.problemId}`);
        if (d.claimId !== undefined && !p.claim(d.claimId)) throw new Error(`impasse.detected: unknown claim ${d.claimId}`);
        if (!(IMPASSE_KINDS as readonly string[]).includes(d.kind)) throw new Error(`impasse.detected: unknown kind ${JSON.stringify(d.kind)}`);
        if (!(IMPASSE_ACTIONS as readonly string[]).includes(d.action)) throw new Error(`impasse.detected: unknown action ${JSON.stringify(d.action)}`);
        if (!Array.isArray(d.evidence) || d.evidence.length === 0 || d.evidence.some((e) => typeof e !== "string" || e === "")) throw new Error("impasse.detected: the evidence is a list of short lines, at least one");
        return;
      }
      case "child.started": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (!(CHILD_KINDS as readonly string[]).includes(d.kind)) throw new Error(`child.started: unknown kind ${JSON.stringify(d.kind)}`);
        if (typeof d.childId !== "string" || d.childId === "" || typeof d.resumeKey !== "string" || d.resumeKey === "") throw new Error("child.started needs a childId and a resumeKey");
        if (d.problemId !== undefined && !p.problem(d.problemId)) throw new Error(`unknown problem ${d.problemId}`);
        if (d.goal.claimId !== undefined && !p.claim(d.goal.claimId)) throw new Error(`child ${d.childId}: unknown claim ${d.goal.claimId}`);
        return;
      }
      case "child.finished":
        this.onlyOrchestrator(event.type, actor);
        return;
      case "pack.installed":
      case "pack.removed": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (typeof d.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(d.name)) throw new Error(`${event.type}: bad pack name ${JSON.stringify(d.name)}`);
        if (typeof d.version !== "string" || d.version === "") throw new Error(`${event.type}: pack ${d.name} needs a version`);
        if (typeof d.hash !== "string" || !/^[0-9a-f]{64}$/.test(d.hash)) throw new Error(`${event.type}: pack ${d.name} needs the sha256 of its content`);
        return;
      }
      case "intake.consented": {
        const d = event.data;
        if (typeof d.problemId !== "string" || d.problemId === "") throw new Error("intake.consented names the problem");
        if (typeof d.allowed !== "boolean") throw new Error("intake.consented: allowed is true or false");
        if (!["asked", "flag", "bench", "private", "default"].includes(d.via)) throw new Error(`intake.consented: via is asked, flag, bench, private or default, not ${String(d.via)}`);
        if ((d.via === "asked" || d.via === "flag") && !actor.startsWith("human:")) throw new Error(`intake.consented: an answer of ${d.via} is a person's, written by human:NAME, not by ${actor}`);
        if (d.via !== "asked" && d.via !== "flag") this.onlyOrchestrator(event.type, actor);
        if (d.via === "private" && d.allowed) throw new Error("intake.consented: --private never allows");
        return;
      }
      case "intake.finished": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (typeof d.problemId !== "string" || d.problemId === "") throw new Error("intake.finished names the problem");
        if (d.state !== "done" && d.state !== "skipped") throw new Error(`intake.finished: state is done or skipped, not ${String(d.state)}`);
        if (d.state === "skipped" && (typeof d.reason !== "string" || d.reason === "")) throw new Error("intake.finished: a skipped step says why");
        if (!(d.usd >= 0) || !(d.capUsd >= 0)) throw new Error("intake.finished: usd and capUsd are non-negative numbers");
        return;
      }
      case "statement.signed": {
        const d = event.data;
        if (!actor.startsWith("human:")) throw new Error(`statement.signed is a person's signature, written by human:NAME, not by ${actor}`);
        if (d.source !== "prose" && d.source !== "lean") throw new Error(`statement.signed: source is prose or lean, not ${String(d.source)}`);
        if (typeof d.statement !== "string" || d.statement.trim() === "") throw new Error("statement.signed names the statement that was signed");
        if (d.source === "prose" && (typeof d.prose !== "string" || d.prose.trim() === "")) throw new Error("statement.signed: a prose statement carries the person's prose");
        if (typeof d.problemId !== "string" || d.problemId === "") throw new Error("statement.signed names the problem the statement is the target of");
        return;
      }
      case "memory.epoch_opened": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        const expected = p.currentEpoch() + 1;
        if (d.epoch !== expected) throw new Error(`this is epoch ${expected} of the memory, not ${String(d.epoch)}`);
        if (typeof d.reason !== "string" || d.reason === "") throw new Error(`epoch ${d.epoch}: an epoch needs a reason`);
        if (!Array.isArray(d.changes) || d.changes.length === 0) throw new Error(`epoch ${d.epoch}: it opens because something changed, and changes says what`);
        for (const change of d.changes) {
          if (!EPOCH_FIELDS.includes(change?.field)) throw new Error(`epoch ${d.epoch}: ${JSON.stringify(change)} is not a change that opens an epoch (${EPOCH_FIELDS.join(", ")})`);
          if (typeof change.from !== "string" || typeof change.to !== "string" || change.from === change.to) {
            throw new Error(`epoch ${d.epoch}: the change of ${change.field} goes from one value to another`);
          }
        }
        this.checkProvenance(`epoch ${d.epoch}`, d.provenance, true);
        return;
      }
      case "task.created":
        this.onlyOrchestrator(event.type, actor);
        this.checkTaskCreated(event.data);
        return;
      case "task.assigned": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        const task = p.task(d.taskId);
        if (!task) throw new Error(`unknown task ${d.taskId}`);
        if (task.status !== "pending" && task.status !== "ready" && task.status !== "blocked") {
          throw new Error(`task ${d.taskId} is ${task.status}: only a task that has not started can change owner`);
        }
        if (typeof d.owner !== "string" || d.owner === "") throw new Error(`task ${d.taskId}: the owner must name who works on it`);
        if (typeof d.reason !== "string" || d.reason === "") throw new Error(`task ${d.taskId}: a new owner needs a reason`);
        return;
      }
      case "task.status_changed":
        this.onlyOrchestrator(event.type, actor);
        this.checkTaskMove(event.data);
        return;
      case "task.routed": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (!p.task(d.taskId)) throw new Error(`unknown task ${d.taskId}`);
        if (!isRouteAction(d.action)) throw new Error(`task ${d.taskId}: unknown routing action ${String(d.action)}`);
        if (typeof d.signal !== "object" || d.signal === null || !isRouteSignalType(d.signal.type)) {
          throw new Error(`task ${d.taskId}: unknown routing signal ${JSON.stringify(d.signal)}`);
        }
        if (typeof d.signal.value !== "string" || d.signal.value === "") throw new Error(`task ${d.taskId}: a routing signal needs a value`);
        if (typeof d.reason !== "string" || d.reason === "") throw new Error(`task ${d.taskId}: a routing decision needs a reason`);
        if (d.attemptId !== undefined && !p.attempt(d.attemptId)) throw new Error(`unknown attempt ${d.attemptId}`);
        if (d.nodeId !== undefined && !p.node(d.nodeId)) throw new Error(`unknown node ${d.nodeId}`);
        return;
      }
      case "ladder.escalated": {
        this.onlyOrchestrator(event.type, actor);
        const d = event.data;
        if (!p.problem(d.problemId)) throw new Error(`unknown problem ${d.problemId}`);
        const rung = p.ladderRung(d.problemId);
        if (d.from !== rung) throw new Error(`problem ${d.problemId} is on rung ${rung}, not ${String(d.from)}`);
        if (!Number.isInteger(d.to) || d.to <= d.from) throw new Error(`problem ${d.problemId}: a ladder moves up (${String(d.from)} to ${String(d.to)})`);
        if (!Array.isArray(d.lines) || d.lines.length === 0 || d.lines.some((l) => typeof l !== "string" || l === "")) {
          throw new Error(`problem ${d.problemId}: a rung is made of lines`);
        }
        if (!(typeof d.threshold === "number" && d.threshold > 0 && d.threshold <= 1)) throw new Error(`problem ${d.problemId}: the threshold is a fraction of the budget`);
        if (!(Number.isFinite(d.budgetUsd) && d.budgetUsd > 0 && Number.isFinite(d.sinceProgressUsd) && d.sinceProgressUsd >= 0)) {
          throw new Error(`problem ${d.problemId}: the ladder needs the budget and the spend`);
        }
        if (d.sinceProgressUsd < d.threshold * d.budgetUsd - 1e-9) {
          throw new Error(`problem ${d.problemId}: ${String(d.sinceProgressUsd)} of ${String(d.budgetUsd)} dollars is under the threshold ${String(d.threshold)}`);
        }
        if (typeof d.reason !== "string" || d.reason === "") throw new Error(`problem ${d.problemId}: a move up the ladder needs a reason`);
        return;
      }
    }
  }

  /**
   * A gate answer is one the rule could have given: a site and an action that go together, numbers that are numbers, a
   * threshold that is the share of what is left times the chance of success, and an answer that follows from it. The
   * exploration floor is the only way a launch goes over the threshold; a widening needs Lean progress or the floor.
   */
  /** The rule's numbers: the chance in [0, 1] and the threshold it makes with the share and what is left. Returns the threshold. */
  private checkThreshold(what: string, d: EventDataMap["budget.gated"]): number {
    const p = d.pSuccess;
    const t = d.thresholdUsd;
    if (p === undefined || t === undefined) throw new Error(`${what}: the rule needs the chance of success and the threshold`);
    if (!(p >= 0 && p <= 1)) throw new Error(`${what}: pSuccess must be from 0 to 1, got ${String(p)}`);
    const expected = d.share * d.remainingUsd * p;
    if (Math.abs(t - expected) > 1e-9 + 1e-6 * Math.abs(expected)) {
      throw new Error(`${what}: the threshold ${String(t)} is not ${String(d.share)} x ${String(d.remainingUsd)} x ${String(p)}`);
    }
    return t;
  }

  private checkGate(d: EventDataMap["budget.gated"]): void {
    const what = `gate answer for ${d.problemId}`;
    if (!this.projection.problem(d.problemId)) throw new Error(`${what}: unknown problem ${d.problemId}`);
    if (!(GATE_SITES as readonly string[]).includes(d.site)) throw new Error(`${what}: unknown site ${String(d.site)}`);
    if (!(GATE_ACTIONS as readonly string[]).includes(d.action)) throw new Error(`${what}: unknown action ${String(d.action)}`);
    if (!(GATE_DECIDERS as readonly string[]).includes(d.by)) throw new Error(`${what}: unknown deciding party ${String(d.by)}`);
    for (const name of ["estimateUsd", "remainingUsd"] as const) {
      if (typeof d[name] !== "number" || !Number.isFinite(d[name]) || d[name] < 0) throw new Error(`${what}: ${name} must be a non-negative number`);
    }
    if (typeof d.budgetUsd !== "number" || !(d.budgetUsd > 0) || !Number.isFinite(d.budgetUsd)) throw new Error(`${what}: budgetUsd must be positive`);
    if (typeof d.share !== "number" || !(d.share > 0 && d.share <= 1)) throw new Error(`${what}: share must be from 0 to 1 (above 0)`);
    if (typeof d.reason !== "string" || d.reason === "") throw new Error(`${what}: a gate decision needs a reason`);
    if (d.site === "wave") {
      if (d.action === "launch") throw new Error(`${what}: a wave is probed, widened or skipped, not launched`);
    } else if (d.action === "probe" || d.action === "widen") {
      throw new Error(`${what}: only a wave is widened or probed, not a ${d.site}`);
    }
    if (d.action === "probe" && d.by !== "probe") throw new Error(`${what}: a probe is the problem's first launch: by must be probe`);
    if (d.exploration && d.by !== "floor") throw new Error(`${what}: exploration is the floor's: by must be floor`);
    switch (d.by) {
      case "rule": {
        const t = this.checkThreshold(what, d);
        if (d.action === "skip") {
          if (d.estimateUsd <= t) throw new Error(`${what}: the rule skips ${String(d.estimateUsd)} under the threshold ${String(t)}`);
        } else {
          if (d.estimateUsd > t + 1e-9) throw new Error(`${what}: the rule launches ${String(d.estimateUsd)} over the threshold ${String(t)}`);
          if (d.action === "widen" && d.progress !== true) throw new Error(`${what}: a wave widens only after Lean progress`);
        }
        return;
      }
      case "floor": {
        if (!d.exploration) throw new Error(`${what}: the exploration floor says so: exploration must be true`);
        if (d.action === "skip" || d.action === "probe") throw new Error(`${what}: the floor only lets a launch through`);
        const draw = d.floorDraw;
        const fraction = d.floorFraction;
        if (typeof draw !== "number" || typeof fraction !== "number") throw new Error(`${what}: a floor answer records its draw and the fraction it lets through`);
        if (!(draw >= 0 && draw < 1 && fraction > 0 && fraction <= 1 && draw < fraction)) {
          throw new Error(`${what}: the floor's draw ${String(draw)} is not under its fraction ${String(fraction)} (a draw in [0, 1), a fraction above 0 and at most 1)`);
        }
        // The floor lets through what the rule skipped: a widening that waited for Lean progress that never came (no numbers to check),
        // or a launch over the threshold.
        if (d.progress === false && d.action === "widen") {
          if (d.pSuccess !== undefined || d.thresholdUsd !== undefined) this.checkThreshold(what, d);
          return;
        }
        const t = this.checkThreshold(what, d);
        if (!(d.estimateUsd > t + 1e-9)) throw new Error(`${what}: the floor lets through what the rule skipped, and ${String(d.estimateUsd)} is not over the threshold ${String(t)}`);
        return;
      }
      case "probe":
        if (d.site !== "wave" || d.action !== "probe") throw new Error(`${what}: a probe is the problem's first launch: a wave probed, by probe`);
        return;
      case "progress":
        // A session of a `long` problem follows the frontier's growth: launched while it grew within the last few sessions (progress true), stopped when it did not (false).
        if (d.site === "session") {
          if (d.progress === undefined || (d.action === "skip") === d.progress || (d.action !== "skip" && d.action !== "launch")) throw new Error(`${what}: a session by progress is launched with progress true or skipped with progress false`);
          return;
        }
        // A wave of a long-proof run widens on Lean progress (progress true); otherwise a wave by progress is a skip for want of it (false).
        if (d.site === "wave" && d.action === "widen") {
          if (d.progress !== true) throw new Error(`${what}: a wave widened by progress says progress true`);
          return;
        }
        if (d.site !== "wave" || d.action !== "skip" || d.progress !== false) throw new Error(`${what}: no progress is what a progress skip says: a wave skipped with progress false`);
        return;
      case "decide": {
        if (typeof d.decisionId !== "string" || d.decisionId === "") throw new Error(`${what}: a decide answer names its decision`);
        const decision = this.projection.decision(d.decisionId);
        if (decision === undefined) throw new Error(`${what}: the decision ${d.decisionId} is not in the journal`);
        if (decision.problem_id !== d.problemId) throw new Error(`${what}: the decision ${d.decisionId} is about ${decision.problem_id}, not this problem`);
        const site = d.site === "wave" || d.site === "session" ? "budget.wave" : "budget.line";
        if (decision.site !== site) throw new Error(`${what}: a ${d.site} is decided at ${site}, not at ${decision.site}`);
        const answered = decision.data.answer === "launch" ? ["launch", "widen"] : decision.data.answer === "skip" ? ["skip"] : [];
        if (!answered.includes(d.action)) throw new Error(`${what}: the decision ${d.decisionId} answered ${String(decision.data.answer)}, which is not ${d.action}`);
        if (d.action === "widen" && d.progress !== true) throw new Error(`${what}: a wave widens only after Lean progress`);
        if (d.action === "probe") throw new Error(`${what}: a probe is not decided`);
        return;
      }
      case "memory":
        if (d.action !== "skip") throw new Error(`${what}: a claim certified earlier is skipped`);
        return;
    }
  }

  /**
   * A decision names a site that may use decide, a backend, and a distribution over its labels that
   * sums to 1 with the answer among them. It changes no claim, and only the orchestrator writes it.
   */
  private checkDecision(d: EventDataMap["decision.made"]): void {
    const p = this.projection;
    const what = `decision ${d.decisionId}`;
    if (p.decision(d.decisionId)) throw new Error(`${what} already exists`);
    if (!p.problem(d.problemId)) throw new Error(`${what}: unknown problem ${d.problemId}`);
    if (d.claimId !== undefined && !p.claim(d.claimId)) throw new Error(`${what}: unknown claim ${d.claimId}`);
    if (p.decisionByKey(d.problemId, d.key)) throw new Error(`${what}: the problem already holds a decision for this question (${d.key})`);
    const site = decisionSiteProblem(d.site);
    if (site !== undefined) throw new Error(`${what}: ${site}`);
    const types = DECISION_SITES[d.site] ?? [];
    if (!types.includes(d.type)) throw new Error(`${what}: ${d.site} asks ${types.join(" or ")}, not a ${d.type}`);
    for (const [name, backend] of [["backend", d.backend], ["requested", d.requested]] as const) {
      if (!(DECISION_BACKENDS as readonly string[]).includes(backend)) throw new Error(`${what}: unknown ${name} ${String(backend)}`);
    }
    if (d.backend !== d.requested && (typeof d.fallback !== "string" || d.fallback === "")) {
      throw new Error(`${what}: ${d.requested} was asked and ${d.backend} answered, so it says why`);
    }
    if (!Array.isArray(d.labels) || d.labels.length < 2 || new Set(d.labels).size !== d.labels.length) {
      throw new Error(`${what}: labels are two or more distinct names`);
    }
    let total = 0;
    for (const label of d.labels) {
      const q = d.probabilities?.[label];
      if (typeof q !== "number" || !Number.isFinite(q) || q < 0 || q > 1) throw new Error(`${what}: the probability of ${label} must be a number from 0 to 1`);
      total += q;
    }
    if (Object.keys(d.probabilities).length !== d.labels.length) throw new Error(`${what}: probabilities has a key that is not a label`);
    if (Math.abs(total - 1) > 1e-3) throw new Error(`${what}: the probabilities sum to ${total}, not 1`);
    const answer = d.type === "noul" ? (d.answer === true ? "yes" : d.answer === false ? "no" : undefined) : d.answer;
    if (typeof answer !== "string" || !d.labels.includes(answer)) throw new Error(`${what}: the answer ${JSON.stringify(d.answer)} is not one of its labels`);
    if (typeof d.costUsd !== "number" || !Number.isFinite(d.costUsd) || d.costUsd < 0) throw new Error(`${what}: costUsd must be a non-negative number`);
    if (!SITE.test(d.site)) throw new Error(`${what}: bad site`);
  }

  /** A provenance, when there is one (or has to be), has the six fields of the stamp. */
  private checkProvenance(what: string, provenance: unknown, required = false): void {
    if (provenance === undefined) {
      if (required) throw new Error(`${what} needs a provenance`);
      return;
    }
    const problems = provenanceProblems(provenance);
    if (problems.length > 0) throw new Error(`${what}: ${problems.join("; ")}`);
  }

  /** The items a draw included and withheld are two lists of ids, with no id twice and none in both. */
  private checkDraw(attemptId: string, included: unknown, withheld: unknown): void {
    const seen = new Set<string>();
    for (const [name, list] of [["included", included], ["withheld", withheld]] as const) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw new Error(`attempt ${attemptId}: ${name} is a list of item ids`);
      for (const id of list) {
        if (typeof id !== "string" || id === "") throw new Error(`attempt ${attemptId}: ${name} holds item ids`);
        if (seen.has(id)) throw new Error(`attempt ${attemptId}: item ${id} is drawn twice (included and withheld together, or listed twice)`);
        seen.add(id);
      }
    }
  }

  /** Task events are the orchestrator's: a line proposes a task through its context and the orchestrator commits it. */
  private onlyOrchestrator(type: EventType, actor: string): void {
    if (actor !== TASK_WRITER) throw new Error(`${type} is written by the ${TASK_WRITER} only, not by ${actor}`);
  }

  /** A signature is a person's: an edge reaches `human_signed` only through an event of `human:NAME` (documentation/human.md). */
  private checkSigner(what: string, status: string, actor: string): void {
    if (status === "human_signed" && !actor.startsWith("human:")) {
      throw new Error(`${what}: human_signed is a person's signature, written by human:NAME, not by ${actor}`);
    }
  }

  private checkTaskCreated(d: EventDataMap["task.created"]): void {
    const p = this.projection;
    if (p.task(d.taskId)) throw new Error(`task ${d.taskId} already exists`);
    if (!isTaskKind(d.kind)) throw new Error(`task ${d.taskId} has unknown kind ${String(d.kind)}`);
    if (d.problemId !== undefined && !p.problem(d.problemId)) throw new Error(`unknown problem ${d.problemId}`);
    if (d.claimId !== undefined && !p.claim(d.claimId)) throw new Error(`unknown claim ${d.claimId}`);
    if (d.edgeId !== undefined && !p.edge(d.edgeId)) throw new Error(`unknown edge ${d.edgeId}`);
    if (!Array.isArray(d.dependsOn)) throw new Error(`task ${d.taskId}: dependsOn must be a list of task ids`);
    if (new Set(d.dependsOn).size !== d.dependsOn.length) throw new Error(`task ${d.taskId} depends on a task twice`);
    // A task depends only on tasks that already exist, so the dependencies cannot make a cycle.
    for (const id of d.dependsOn) {
      if (!p.task(id)) throw new Error(`task ${d.taskId} depends on unknown task ${id}`);
    }
    if (d.parentTaskId !== undefined && !p.task(d.parentTaskId)) throw new Error(`unknown parent task ${d.parentTaskId}`);
    const shape = [...acceptanceProblems(d.acceptance), ...budgetProblems(d.budget)];
    if (shape.length > 0) throw new Error(`task ${d.taskId}: ${shape.join("; ")}`);
    if (d.acceptance.type === "claim" && !p.claim(d.acceptance.claimId)) throw new Error(`task ${d.taskId}: its criterion names unknown claim ${d.acceptance.claimId}`);
    if (d.acceptance.type === "edge" && !p.edge(d.acceptance.edgeId)) throw new Error(`task ${d.taskId}: its criterion names unknown edge ${d.acceptance.edgeId}`);
    if (d.owner !== undefined && (typeof d.owner !== "string" || d.owner === "")) throw new Error(`task ${d.taskId}: the owner must name who works on it`);
    if (d.proposedBy !== undefined && (typeof d.proposedBy !== "string" || d.proposedBy === "")) {
      throw new Error(`task ${d.taskId}: proposedBy must name the line that proposed it`);
    }
  }

  /**
   * The deterministic rules of the ledger. A task is `ready` when its dependencies are `done`; it
   * `runs` with an owner; it is `blocked` by something named; it is `done` only when its acceptance
   * criterion holds in the projection; a `running` task goes back to `ready` only after the run was
   * resumed since it started. Nothing here reads or writes a claim: a task event never changes a
   * claim's status.
   */
  private checkTaskMove(d: EventDataMap["task.status_changed"]): void {
    const p = this.projection;
    const task = p.task(d.taskId);
    if (!task) throw new Error(`unknown task ${d.taskId}`);
    if (!isTaskStatus(d.from) || !isTaskStatus(d.to)) throw new Error(`task ${d.taskId}: unknown status ${String(d.from)} -> ${String(d.to)}`);
    if (task.status !== d.from) throw new Error(`task ${d.taskId} is ${task.status}, not ${d.from}`);
    assertTaskTransition(d.from, d.to);
    if (typeof d.reason !== "string" || d.reason === "") throw new Error(`task ${d.taskId}: a status change needs a reason`);
    if (d.to !== "blocked" && d.blockedBy !== undefined) throw new Error(`task ${d.taskId}: only a blocked task has blockedBy`);

    if (d.to === "ready" || d.to === "running") {
      const open = task.depends_on.filter((id) => p.task(id)?.status !== "done");
      if (open.length > 0) throw new Error(`task ${d.taskId} cannot be ${d.to}: ${open.join(", ")} not done`);
    }
    if (d.from === "blocked" && d.to === "ready") {
      const open = (task.blocked_by ?? []).filter((id) => !EXTERNAL_BLOCKER.test(id) && p.task(id)?.status !== "done");
      if (open.length > 0) throw new Error(`task ${d.taskId} is still blocked by ${open.join(", ")}`);
    }
    if (d.from === "running" && d.to === "ready" && !(task.running_seq !== null && p.lastResumedSeq() > task.running_seq)) {
      throw new Error(`task ${d.taskId} can go back to ready only after the run was resumed since it started`);
    }
    if (d.to === "running" && task.owner === null) throw new Error(`task ${d.taskId} has no owner, so it cannot run`);
    if (d.to === "blocked") {
      const by = d.blockedBy;
      if (!Array.isArray(by) || by.length === 0) throw new Error(`task ${d.taskId} is blocked by nothing: blockedBy names what it waits for`);
      if (new Set(by).size !== by.length) throw new Error(`task ${d.taskId}: blockedBy names the same thing twice`);
      for (const id of by) {
        if (typeof id !== "string") throw new Error(`task ${d.taskId}: blockedBy holds task ids and ext:<name> keys`);
        if (EXTERNAL_BLOCKER.test(id)) continue;
        if (id === d.taskId) throw new Error(`task ${d.taskId} cannot be blocked by itself`);
        const blocker = p.task(id);
        if (!blocker) throw new Error(`task ${d.taskId} is blocked by unknown task ${id}`);
        if (blocker.status === "done") throw new Error(`task ${d.taskId} is blocked by task ${id}, which is done`);
      }
    }
    if (d.to === "done" && !acceptanceHolds(task.acceptance, { claimStatus: (id) => p.claim(id)?.status, edgeStatus: (id) => p.edge(id)?.status })) {
      throw new Error(`task ${d.taskId} cannot be done: its criterion does not hold (${describeAcceptance(task.acceptance)})`);
    }
  }

  /**
   * Trust policy for edges: an edge is `lean_checked` only when Lean checked its link lemma, that
   * is, a valid validation (fast check or certification) of a claim whose statement is the link's.
   * Whether the lemma says what the edge says is the job of whoever proposed it; a claim's status
   * still needs a certified proof of that claim, so a wrong edge can mislead a search but cannot
   * prove anything.
   */
  private checkLink(edgeId: string, link: EdgeLink | undefined, validationId: string | undefined): void {
    if (link === undefined) throw new Error(`edge ${edgeId} has no link lemma, so it cannot be lean_checked`);
    const validation = validationId === undefined ? undefined : this.projection.validation(validationId);
    if (!validation || validation.verdict !== "valid" || validation.negation) {
      throw new Error(`edge ${edgeId} can be lean_checked only with a valid validation of its link lemma`);
    }
    const claim = this.projection.claim(validation.claim_id);
    if (!claim || statementIdV0(claim.statement) !== statementIdV0(link.statement)) {
      throw new Error(`validation ${validationId} checks claim ${validation.claim_id}, not the link lemma of edge ${edgeId}`);
    }
  }

  close(): void {
    this.unsubscribe();
    this.log.close();
    this.projection.close();
  }
}
