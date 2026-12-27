// Reference rule for closing a Pi worker pane from Daintree: close only when
// the pane is BOTH this session's own launch AND verifiably finished.
// Pure function over facts the caller already read; returns the first refusal.
// Documented in skills/operating-pi.md. Not shipped in the .dntr.

// "A few seconds apart": the first and last screen reads must be at least this far apart.
export const MIN_READ_GAP_MS = 2000;

const PENDING = ["unresolvedWork", "question", "approval", "queuedInput", "typedInput", "decisions", "driverClaim"];

export function closeGate(f) {
  if (!f || typeof f.terminalId !== "string" || f.terminalId === "") return refuse("no-terminal-id");
  // Ownership: positive evidence for this exact id, from both sources.
  // launched: [{ terminalId, incarnation, launchedAt, handbackRequested }]
  // recorded from this session's own agent.launch results; the pane's current
  // incarnation must be that one. sendsAfterLaunch counts this session's
  // sends to the pane since the launch.
  const s = f.status ?? {};
  if (!Array.isArray(f.launched)) return refuse("not-own-launch");
  const mine = f.launched.find((l) => l && l.terminalId === f.terminalId);
  if (!mine) return refuse("not-own-launch");
  if (!Number.isInteger(mine.incarnation) || s.agentIncarnation !== mine.incarnation) return refuse("incarnation-mismatch");
  if (!Array.isArray(f.ownedIds) || !f.ownedIds.includes(f.terminalId)) return refuse("not-in-owned-list");
  // Completion: a saved done handback answering the latest assignment.
  const h = s.lastHandback;
  if (!h) return refuse("no-handback");
  if (h.report !== "done") return refuse("handback-not-done");
  if (h.submissionToken === undefined && f.lastSentToken === undefined) {
    // A handback to the launch prompt: Daintree mints a submissionToken only
    // for sends, so this one has none. It answers the latest assignment only
    // when the launch prompt asked for it, nothing was sent after the launch,
    // it was seen after the launch, and the status read is this pane's own.
    if (mine.handbackRequested !== true) return refuse("launch-asked-no-handback");
    if (!Number.isInteger(f.sendsAfterLaunch) || f.sendsAfterLaunch < 0) return refuse("sends-unknown");
    if (f.sendsAfterLaunch !== 0) return refuse("send-after-launch");
    if (!Number.isFinite(mine.launchedAt) || !Number.isFinite(h.observedAt) || h.observedAt <= mine.launchedAt) return refuse("handback-before-launch");
    if (s.terminalId !== f.terminalId) return refuse("handback-other-pane");
  } else if (typeof f.lastSentToken !== "string" || f.lastSentToken === "" || h.submissionToken !== f.lastSentToken) {
    return refuse("handback-not-latest");
  }
  if (s.agentState === "working") return refuse("working");
  if (s.agentState !== "waiting" && s.agentState !== "completed") return refuse("state-not-settled");
  const p = f.pending ?? {};
  for (const k of PENDING) {
    if (p[k] === undefined) return refuse("pending-unknown:" + k);
    if (p[k] !== false) return refuse("pending:" + k);
  }
  // Two or more reads, every index present (no holes), each a blank editor
  // with a captured screen and a read time; the first and last at least
  // MIN_READ_GAP_MS apart, and every screen the same.
  const r = f.reads;
  if (!Array.isArray(r) || r.length < 2) return refuse("needs-two-reads");
  for (let i = 0; i < r.length; i++) {
    const x = r[i];
    if (!x || typeof x !== "object") return refuse("read-missing");
    if (x.editorBlank !== true) return refuse("editor-not-blank");
    if (typeof x.screen !== "string" || x.screen === "") return refuse("screen-unknown");
    if (!Number.isFinite(x.at)) return refuse("read-time-unknown");
  }
  if (r[r.length - 1].at - r[0].at < MIN_READ_GAP_MS) return refuse("reads-too-close");
  for (let i = 1; i < r.length; i++) if (r[i].screen !== r[0].screen) return refuse("screen-changed");
  return { close: true, route: "terminal.closeOwned" };
}

function refuse(reason) {
  return { close: false, reason };
}
