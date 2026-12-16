// Reference rule for closing a Pi worker pane from Daintree: close only when
// the pane is BOTH this session's own launch AND verifiably finished.
// Pure function over facts the caller already read; returns the first refusal.
// Documented in skills/operating-pi.md. Not shipped in the .dntr.

const PENDING = ["question", "approval", "queuedInput", "typedInput", "decisions", "driverClaim"];

export function closeGate(f) {
  if (!f || typeof f.terminalId !== "string" || f.terminalId === "") return refuse("no-terminal-id");
  // Ownership: positive evidence for this exact id, from both sources.
  if (!Array.isArray(f.launchedIds) || !f.launchedIds.includes(f.terminalId)) return refuse("not-own-launch");
  if (!Array.isArray(f.ownedIds) || !f.ownedIds.includes(f.terminalId)) return refuse("not-in-owned-list");
  // Completion: a saved done handback answering the latest send.
  const s = f.status ?? {};
  const h = s.lastHandback;
  if (!h) return refuse("no-handback");
  if (h.report !== "done") return refuse("handback-not-done");
  if (typeof f.lastSentToken !== "string" || h.submissionToken !== f.lastSentToken) return refuse("handback-not-latest");
  if (s.agentState === "working") return refuse("working");
  if (s.agentState !== "waiting" && s.agentState !== "completed") return refuse("state-not-settled");
  const p = f.pending ?? {};
  for (const k of PENDING) {
    if (p[k] === undefined) return refuse("pending-unknown:" + k);
    if (p[k] !== false) return refuse("pending:" + k);
  }
  const r = f.reads;
  if (!Array.isArray(r) || r.length < 2) return refuse("needs-two-reads");
  if (!r.every((x) => x && x.editorBlank === true)) return refuse("editor-not-blank");
  if (!r.every((x) => x.screen === r[0].screen)) return refuse("screen-changed");
  return { close: true, route: "terminal.closeOwned" };
}

function refuse(reason) {
  return { close: false, reason };
}
