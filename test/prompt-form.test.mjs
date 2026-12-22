// A launch prompt must reach Pi as message text, whatever it starts with.
// Run: node --test test/prompt-form.test.mjs
//
// launchArgv follows Daintree's order (v0.55.0, shared/config/agentRegistry.ts, AgentPromptForm):
// the prompt form's args come after the agent's args and the assigned session id.
// parsePi ports the branches of Pi's parseArgs that a launch reaches
// (earendil-works/pi v1.10.0, packages/coding-agent/src/cli/args.ts:114-321).
// Pi exits with status 1 on any error diagnostic (src/main.ts:679-686).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8"));
const agent = manifest.contributes.agents.find((a) => a.id === "pi");
const SESSION_ID = "11111111-2222-3333-4444-555555555555";

function launchArgv(mode, prompt) {
  const fill = (args, key, value) => args.map((a) => (a === key ? value : a));
  return [
    ...agent.args,
    ...fill(agent.resume.assignSessionIdArgs, "{sessionId}", SESSION_ID),
    ...fill(agent.initialPromptForm[mode].args, "{prompt}", prompt),
  ];
}

function parsePi(args) {
  const out = { messages: [], fileArgs: [], unknownFlags: [], errors: [], print: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      for (const p of args.slice(i + 1)) {
        if (p.startsWith("@")) out.fileArgs.push(p.slice(1));
        else out.messages.push(p);
      }
      break;
    } else if (arg === "--session-id" && i + 1 < args.length) {
      out.sessionId = args[++i];
    } else if (arg === "--tui-mode") {
      out.tuiMode = args[++i];
    } else if (arg === "--print" || arg === "-p") {
      out.print = true;
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("@") && (!next.startsWith("-") || next.startsWith("---"))) {
        out.messages.push(next);
        i++;
      }
    } else if (arg.startsWith("@")) {
      out.fileArgs.push(arg.slice(1));
    } else if (arg.startsWith("--")) {
      out.unknownFlags.push(arg);
    } else if (arg.startsWith("-")) {
      out.errors.push(`Unknown option: ${arg}`);
    } else {
      out.messages.push(arg);
    }
  }
  return out;
}

for (const mode of ["interactive", "headless"]) {
  for (const prompt of ["Explain this patch", "- Explain this patch", "-p", "--print", "--explain this patch", "--"]) {
    test(`${mode}: ${JSON.stringify(prompt)} is the first message`, () => {
      assert.deepEqual(parsePi(launchArgv(mode, prompt)), {
        messages: [prompt],
        fileArgs: [],
        unknownFlags: [],
        errors: [],
        print: mode === "headless",
        sessionId: SESSION_ID,
        tuiMode: "regular",
      });
    });
  }
}
