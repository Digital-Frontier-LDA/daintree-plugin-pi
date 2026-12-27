// Offline checks of plugin.json's detection patterns against synthetic Pi
// screens (no live Pi, no session data). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trustedPattern } from "./trusted-pattern.mjs";

const manifest = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8"));
const agent = manifest.contributes.agents.find((a) => a.id === "pi");
const det = agent.detection;
const rx = (list = []) => list.map((s) => trustedPattern(s));

const RULE = "─".repeat(78);
const FRESH_FOOTER = "0.0%/262k (auto)                                  (provider) model • high";
const DONE_FOOTER = "↑1.3k ↓33k $0.064 13.0%/262k (auto)               (provider) model • high";

// Bottom of a Pi screen: transcript, editor between two rules, path, footer.
const screen = ({ above = ["Final answer text."], editor = "", footer = DONE_FOOTER } = {}) => [
  "Earlier transcript line.",
  ...above,
  "",
  RULE,
  editor,
  RULE,
  "~/code/project",
  footer,
];
const SCREENS = {
  working: screen({ above: ["⠋ Working..."], footer: DONE_FOOTER }),
  retrying: screen({ above: ["⠹ Retrying in 2s"], footer: DONE_FOOTER }),
  freshIdle: screen({ above: ["Pi can explain its own features"], footer: FRESH_FOOTER }),
  doneBlank: screen(),
  doneDraft: screen({ editor: "please also update the README" }),
};
const tail = (lines, n) => lines.slice(-Math.min(n, lines.length));
const anyMatch = (patterns, lines) => lines.some((l) => patterns.some((p) => p.test(l)));

test("every detection pattern compiles and required fields are present", () => {
  assert.ok(det.primaryPatterns.length > 0);
  for (const key of Object.keys(det).filter((k) => k.endsWith("Patterns"))) {
    for (const s of det[key]) assert.doesNotThrow(() => trustedPattern(s), key + ": " + s);
  }
  assert.ok(det.scanLineCount >= 1 && det.scanLineCount <= 1000);
});

test("spinner lines read as working; idle screens do not", () => {
  const primary = rx(det.primaryPatterns);
  assert.ok(anyMatch(primary, tail(SCREENS.working, det.scanLineCount)));
  assert.ok(anyMatch(primary, tail(SCREENS.retrying, det.scanLineCount)));
  for (const name of ["freshIdle", "doneBlank", "doneDraft"]) {
    assert.ok(!anyMatch(primary, tail(SCREENS[name], det.scanLineCount)), name);
  }
});

test("usage footer after a reply reads as completed; fresh footer as a prompt", () => {
  const completion = rx(det.completionPatterns);
  const prompt = rx(det.promptPatterns);
  assert.ok(anyMatch(completion, tail(SCREENS.doneBlank, det.scanLineCount)));
  assert.ok(!anyMatch(completion, tail(SCREENS.freshIdle, det.scanLineCount)));
  assert.ok(anyMatch(prompt, tail(SCREENS.freshIdle, det.scanLineCount)));
  assert.ok(!anyMatch(prompt, tail(SCREENS.doneBlank, det.scanLineCount)));
});

test("completed does not prove an empty editor: a draft reads the same", () => {
  const completion = rx(det.completionPatterns);
  assert.ok(anyMatch(completion, tail(SCREENS.doneDraft, det.scanLineCount)));
});

test("no promptHintPatterns: nothing outside the editor tells blank from draft", () => {
  // Daintree matches hints on every one of the last promptScanLineCount lines,
  // even when the cursor row holds text, so a hint is only safe if it can
  // tell a blank editor from a draft without reading the editor row.
  assert.equal(det.promptHintPatterns, undefined);
  const editorRow = SCREENS.doneBlank.indexOf(RULE) + 1;
  const outside = (s) => s.filter((_, i) => i !== editorRow);
  assert.deepEqual(outside(SCREENS.doneBlank), outside(SCREENS.doneDraft));
});

test("Daintree-assigned --session-id and caller resume flags are distinct options", () => {
  assert.deepEqual(agent.resume.assignSessionIdArgs, ["--session-id", "{sessionId}"]);
  assert.deepEqual(agent.resume.resumeLatestArgs, ["--continue"]);
  const skill = readFileSync(new URL("../skills/operating-pi.md", import.meta.url), "utf8");
  assert.match(skill, /Do not pass \`--continue\`, \`--session\` or \`--session-id\`/);
});

test("trustedPattern refuses a pattern that is too long or not a string", async () => {
  const { MAX_PATTERN_LENGTH } = await import("./trusted-pattern.mjs");
  assert.throws(() => trustedPattern("a".repeat(MAX_PATTERN_LENGTH + 1)), RangeError);
  assert.throws(() => trustedPattern(undefined), TypeError);
  assert.equal(trustedPattern("a".repeat(MAX_PATTERN_LENGTH)).source.length, MAX_PATTERN_LENGTH);
  assert.throws(() => trustedPattern("("), SyntaxError, "invalid syntax stays a SyntaxError, the only error the replay test drops");
});
