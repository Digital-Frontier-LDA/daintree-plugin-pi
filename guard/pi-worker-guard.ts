// Pi extension: fail-closed worker guard for Pi coding-agent sessions on this Mac.
//
// Purpose: make Pi refuse the bash commands the fleet hook
// ~/.daintree/ga-shared/policy/no-interpreter-hook.sh refuses (interpreters,
// test runners, heavy, *.py / *-tests.sh scripts), the forms of them that the
// hook misses, and curl and wget. Policy lives in ./policy.mjs (judgeToolCall); this file only
// wires it into Pi's tool_call event.
//
// Fail-closed behaviour:
//  - If this -e extension fails to LOAD, Pi exits 1 (the session never runs
//    unguarded).
//  - Any error thrown by the handler below returns { block: true }, so a
//    policy crash refuses the tool call rather than allowing it.
//  - judgeToolCall itself wraps all judging in try/catch and turns thrown
//    errors into refusals.
//
// Launch flags for a Pi worker: pi -ne -e <path>/guard/pi-worker-guard.ts --no-mcp
//   -ne       --no-extensions: no discovered, configured or built-in extensions,
//             so only explicit -e paths load (this guard)
//   -e        load this extension (a missing or broken file makes Pi exit 1)
//   --no-mcp  no MCP servers, so no MCP tools (they would be refused anyway)

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { judgeToolCall } from "./policy.mjs";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event) => {
    try {
      const v = judgeToolCall(event.toolName, event.input);
      return v.allow ? undefined : { block: true, reason: v.reason };
    } catch (e) {
      return { block: true, reason: "Pi worker guard error; refused (fail-closed)" };
    }
  });
}
