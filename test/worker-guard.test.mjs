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

test("a refused form comes with a rewrite hint", () => {
  for (const [command, hint] of [
    ["echo `ls`", /use \$\(\.\.\.\)/],
    ["grep foo\\\n  bar", /on one line/],
    ["echo $[1+2]", /use \$\(\(\.\.\.\)\)/],
    ["((x+1))", /use \[ a -lt b \]/],
    ["case x in a) ls ;; esac", /script file/],
    ["cat <(ls)", /write the output to a file/],
    ["A=(1 2)", /plain words or a script file/],
    ["a[1<<EOF ]=1\nls\nEOF", /use plain variables/],
    ["cat <<E'O'F\nEOF", /use a plain <<'EOF'/],
    ["cat <<A <<B\nA\nB", /write the text to a file first/],
    ["ls &", /in the foreground/],
  ]) {
    const v = judgeBash(command);
    assert.equal(v.allow, false, JSON.stringify(command));
    assert.match(v.reason, hint, JSON.stringify(command));
  }
});

test("judgeBash refuses what it cannot parse", () => {
  for (const command of ["echo 'open", 'echo "open', "echo $(ls", "cat <<EOF\nls", "ls \0", "(".repeat(50) + "ls" + ")".repeat(50)]) {
    const v = judgeBash(command);
    assert.equal(v.allow, false, JSON.stringify(command));
    assert.ok(v.reason);
  }
});

// Sizes go up, so a slow pattern fails on the time limit at the first size instead of hanging.
test("unterminated arithmetic with many names is refused within 200 ms", () => {
  for (const terms of [10, 100, 5000]) {
    const command = "echo $((" + Array(terms).fill("$abcdef").join("+") + "(";
    const start = performance.now();
    const v = judgeBash(command);
    const ms = performance.now() - start;
    assert.equal(v.allow, false, terms + " terms");
    assert.match(v.reason, /only plain \$\(\(\.\.\.\)\) arithmetic/, terms + " terms");
    assert.ok(ms < 200, terms + " terms took " + ms + " ms");
  }
});

test("valid arithmetic with 200 names is accepted", () => {
  const names = Array.from({ length: 200 }, (_, i) => (i === 0 ? "$a" : "$b" + i));
  const v = judgeBash("echo $(( " + names.join(" + ") + " ))");
  assert.equal(v.allow, true, v.reason);
});

test("judgeToolCall refuses missing or malformed bash input", () => {
  for (const input of [undefined, null, {}, { command: 42 }]) {
    assert.equal(judgeToolCall("bash", input).allow, false);
  }
});

test("judgeToolCall turns a throw while judging into a refusal", () => {
  const input = { get command() { throw new Error("boom"); } };
  const v = judgeToolCall("bash", input);
  assert.equal(v.allow, false);
  assert.ok(v.reason.includes("boom"));
});

// Loads the real extension with a stub pi and returns its tool_call handler.
// Importing the .ts file needs a Node that strips types by default (22.18+ or 23.6+).
async function loadHandler() {
  const { default: extension } = await import("../guard/pi-worker-guard.ts");
  const handlers = new Map();
  extension({ on: (name, handler) => handlers.set(name, handler) });
  assert.deepEqual([...handlers.keys()], ["tool_call"]);
  return handlers.get("tool_call");
}

test("extension blocks a refused event", async () => {
  const handler = await loadHandler();
  for (const event of [
    { toolName: "bash", input: { command: "node -v" } },
    { toolName: "bash", input: { command: "/usr/bin/env python3 x.py" } },
    { toolName: "codemode", input: {} },
  ]) {
    const r = await handler(event);
    assert.equal(r?.block, true, JSON.stringify(event));
    assert.ok(r.reason);
  }
});

test("extension passes an allowed event", async () => {
  const handler = await loadHandler();
  assert.equal(await handler({ toolName: "bash", input: { command: "git status" } }), undefined);
  assert.equal(await handler({ toolName: "read", input: { path: "x" } }), undefined);
});

test("extension blocks a malformed event", async () => {
  const handler = await loadHandler();
  for (const event of [undefined, null, {}, { toolName: "bash" }, { toolName: "bash", input: { command: 42 } }]) {
    const r = await handler(event);
    assert.equal(r?.block, true, JSON.stringify(event));
    assert.ok(r.reason);
  }
});
