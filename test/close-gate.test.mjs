import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeGate } from "../tools/close-gate.mjs";

const ID = "pi-abcd";
const ok = () => ({
  terminalId: ID,
  launched: [{ terminalId: ID, incarnation: 0 }],
  ownedIds: [ID],
  lastSentToken: "tok-2",
  status: { agentState: "waiting", agentIncarnation: 0, lastHandback: { report: "done", submissionToken: "tok-2" } },
  pending: { unresolvedWork: false, question: false, approval: false, queuedInput: false, typedInput: false, decisions: false, driverClaim: false },
  reads: [{ editorBlank: true, screen: "S", at: 0 }, { editorBlank: true, screen: "S", at: 3000 }],
});
const refusal = (mut) => { const f = ok(); mut(f); return closeGate(f); };

test("finished and own: close through the ownership-enforcing route", () => {
  assert.deepEqual(closeGate(ok()), { close: true, route: "terminal.closeOwned" });
});

const CASES = [
  // ownership
  ["not-own-launch", (f) => { f.launched = [{ terminalId: "pi-other", incarnation: 0 }]; }],
  ["not-own-launch", (f) => { delete f.launched; }],
  ["incarnation-mismatch", (f) => { f.status.agentIncarnation = 1; }],
  ["incarnation-mismatch", (f) => { delete f.launched[0].incarnation; delete f.status.agentIncarnation; }],
  ["not-in-owned-list", (f) => { f.ownedIds = []; }],
  ["not-in-owned-list", (f) => { f.ownedIds = undefined; }],
  ["no-terminal-id", (f) => { f.terminalId = ""; }],
  // completion
  ["no-handback", (f) => { delete f.status.lastHandback; }],
  ["handback-not-done", (f) => { f.status.lastHandback.report = "needs-you"; }],
  ["handback-not-latest", (f) => { f.status.lastHandback.submissionToken = "tok-1"; }],
  ["handback-not-latest", (f) => { delete f.lastSentToken; delete f.status.lastHandback.submissionToken; }],
  ["handback-not-latest", (f) => { f.lastSentToken = ""; f.status.lastHandback.submissionToken = ""; }],
  ["working", (f) => { f.status.agentState = "working"; }],
  ["state-not-settled", (f) => { f.status.agentState = "idle"; }],
  ["pending:unresolvedWork", (f) => { f.pending.unresolvedWork = true; }],
  ["pending:question", (f) => { f.pending.question = true; }],
  ["pending:approval", (f) => { f.pending.approval = true; }],
  ["pending:queuedInput", (f) => { f.pending.queuedInput = true; }],
  ["pending:typedInput", (f) => { f.pending.typedInput = true; }],
  ["pending:decisions", (f) => { f.pending.decisions = true; }],
  ["pending:driverClaim", (f) => { f.pending.driverClaim = true; }],
  ["pending-unknown:driverClaim", (f) => { delete f.pending.driverClaim; }],
  ["needs-two-reads", (f) => { f.reads = [f.reads[0]]; }],
  ["editor-not-blank", (f) => { f.reads[1].editorBlank = false; }],
  ["screen-changed", (f) => { f.reads[1].screen = "S2"; }],
  ["screen-unknown", (f) => { delete f.reads[0].screen; delete f.reads[1].screen; }],
  ["read-missing", (f) => { f.reads = Array(2); }],
  ["read-missing", (f) => { delete f.reads[0]; }],
  ["read-time-unknown", (f) => { delete f.reads[1].at; }],
  ["reads-too-close", (f) => { f.reads[1].at = 500; }],
];
for (const [reason, mut] of CASES) {
  test("refuses: " + reason, () => {
    assert.deepEqual(refusal(mut), { close: false, reason });
  });
}

test("a finished pane that isn't yours is refused, and so is your unfinished one", () => {
  assert.equal(refusal((f) => { f.launched = []; f.ownedIds = []; }).close, false);
  assert.equal(refusal((f) => { delete f.status.lastHandback; }).close, false);
});

test("the skill states both halves and the ownership-enforcing route", () => {
  const skill = readFileSync(new URL("../skills/operating-pi.md", import.meta.url), "utf8");
  assert.match(skill, /both finished and yours/);
  assert.match(skill, /terminal\.closeOwned/);
  assert.match(skill, /submissionToken/);
  assert.match(skill, /incarnation/);
  assert.match(skill, /Never\s+retry a refused close/);
});
