// A stand-in for a coding agent given the job `hole` (plan change EA3): it edits SeshatHole.lean in its working directory as the scenario in
// FAKE_SCENARIO says. With --acp it speaks the Agent Client Protocol (one turn per session/prompt); otherwise it reads the prompt on standard input.
// FAKE_PROOFS is the proof of each turn, separated by "|" (the last one is reused); FAKE_LOG receives every prompt it is sent; FAKE_COST, when set,
// is reported as the cost (over ACP a usage_update, on the CLI a `result` event).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const FILE = "SeshatHole.lean";
const scenario = process.env.FAKE_SCENARIO ?? "prove";
const proofs = (process.env.FAKE_PROOFS ?? "exact hole_ok").split("|");
const cost = process.env.FAKE_COST === undefined ? undefined : Number(process.env.FAKE_COST);
const log = (prompt) => process.env.FAKE_LOG !== undefined && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(prompt)}\n`);
const MESSAGE = "I could not close the bound: the induction step needs a lemma on the sum that I did not find.";

/** The file with the proof between the markers replaced by `proof`. */
function withProof(text, proof) {
  const lines = text.split("\n");
  const begin = lines.findIndex((l) => l.includes("HARNESS:PROOF:BEGIN"));
  const end = lines.findIndex((l) => l.includes("HARNESS:PROOF:END"));
  return [...lines.slice(0, begin + 1), `  ${proof}`, ...lines.slice(end)].join("\n");
}

/** One turn of work on the file; returns what the agent says. */
function work(turn) {
  const text = readFileSync(FILE, "utf8");
  const proof = proofs[Math.min(turn, proofs.length - 1)];
  switch (scenario) {
    case "prove":
      writeFileSync(FILE, withProof(text, proof));
      return `I replaced the proof (turn ${turn + 1}).`;
    case "edit_other": {
      // Proves the lemma, and changes another declaration on the way: a given lemma's proof, or, when there is none, a lemma of its own above.
      const proved = withProof(text, proof);
      writeFileSync(FILE, proved.includes("sorry") ? proved.replace("sorry", "exact hole_ok") : proved.replace(/(HARNESS:AUX:BEGIN[^\n]*\n)/, "$1lemma aux_extra : True := by\n  trivial\n"));
      return "I proved it and tidied a given lemma.";
    }
    case "extra_file":
      writeFileSync(FILE, withProof(text, proof));
      writeFileSync("Notes.lean", "-- notes\n");
      return "I proved it and left notes.";
    case "nothing":
      return MESSAGE;
    default:
      process.stderr.write(`unknown scenario ${scenario}\n`);
      process.exit(2);
  }
}

if (!process.argv.includes("--acp")) {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  log(prompt);
  const said = work(0);
  if (cost !== undefined) console.log(JSON.stringify({ type: "result", result: said, total_cost_usd: cost }));
  else console.log(said);
  process.exit(0);
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let turn = 0;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line);
  switch (message.method) {
    case "initialize":
      return send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "fake-hole", version: "0.1.0" } } });
    case "session/new":
      return send({ id: message.id, result: { sessionId: "sess_hole" } });
    case "session/prompt": {
      const sessionId = message.params.sessionId;
      log(message.params.prompt.map((p) => p.text).join(""));
      const said = work(turn);
      turn += 1;
      send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: said } } } });
      if (cost !== undefined) send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", used: 100, size: 1000, cost: { amount: cost * turn, currency: "USD" } } } });
      return send({ id: message.id, result: { stopReason: "end_turn" } });
    }
    case "session/cancel":
      return;
    default:
      return send({ id: message.id, error: { code: -32601, message: "method not found" } });
  }
});
