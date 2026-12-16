// Tests for the Pi worker guard (guard/policy.mjs) and the extension file.
// Run with: node --test test/worker-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { judgeBash, judgeToolCall } from "../guard/policy.mjs";

// Read guard/cases.tsv: lines starting with # are comments; columns are
// expect<TAB>source<TAB>command; the two characters backslash-n in a command
// mean a newline.
const casesPath = new URL("../guard/cases.tsv", import.meta.url);
const rows = readFileSync(casesPath, "utf8")
  .split("\n")
  .filter((l) => l.length > 0 && !l.startsWith("#"))
  .map((l) => {
    const parts = l.split("\t");
    const expect = parts[0];
    const command = parts.slice(2).join("\t").replace(/\\n/g, "\n");
    return { expect, command };
  });

assert.ok(rows.length > 0, "cases.tsv yielded no rows");

// One test per row: the verdict of judgeBash must match the row's expectation.
for (const { expect, command } of rows) {
  test(`cases.tsv: ${command.replace(/\n/g, "\\n")}`, () => {
    const v = judgeBash(command);
    assert.equal(v.allow, expect === "allow");
  });
}

test("judgeBash refuses a non-string command", () => {
  const v = judgeBash(undefined);
  assert.equal(v.allow, false);
  assert.ok(v.reason);
});

test("judgeToolCall refuses bash running node", () => {
  const v = judgeToolCall("bash", { command: "node -v" });
  assert.equal(v.allow, false);
  assert.ok(v.reason.includes("REFUSED by the Pi worker guard"));
});

test("judgeToolCall allows a read tool call", () => {
  const v = judgeToolCall("read", { path: "x" });
  assert.equal(v.allow, true);
});

test("judgeToolCall refuses an unknown tool name", () => {
  const v = judgeToolCall("codemode", {});
  assert.equal(v.allow, false);
  assert.ok(v.reason);
});

test("judgeToolCall refuses an mcp tool name", () => {
  const v = judgeToolCall("mcp__x", {});
  assert.equal(v.allow, false);
  assert.ok(v.reason);
});

test("refusal reason carries the guard banner", () => {
  const v = judgeBash("node -v");
  assert.equal(v.allow, false);
  assert.ok(v.reason.includes("REFUSED by the Pi worker guard"));
});

test("extension file wires the fail-closed tool_call handler", () => {
  const extPath = new URL("../guard/pi-worker-guard.ts", import.meta.url);
  const src = readFileSync(extPath, "utf8");
  assert.ok(src.includes('pi.on("tool_call"'));
  assert.ok(src.includes("block: true"));
  assert.ok(src.includes("catch"));
});
