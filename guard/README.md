# Pi worker guard

A Pi extension that makes a Pi worker refuse, fail-closed, the commands the fleet's
Claude Code worker hook refuses. It ports `~/.daintree/ga-shared/policy/no-interpreter-hook.sh`
(sha256 `1da32ec5…`), which also covers the 10 deny rules of `qwen-worker-settings.json`
(`90c70ea4…`: python, python3, pytest, uv run, uv, pip, pip3, heavy, heavy-pool, shellcheck).

| File | Role |
|---|---|
| `policy.mjs` | The rules, as plain JavaScript: `judgeBash(command)`, `judgeToolCall(toolName, input)`. |
| `pi-worker-guard.ts` | The Pi extension: on `tool_call`, blocks whatever `policy.mjs` refuses. |
| `cases.tsv` | Shared cases: the hook selftest's 28, plus extras. |
| `parity.sh` | Runs the real fleet hook on `cases.tsv` (bash + jq) to prove the cases are the hook's verdicts. |
| `../test/worker-guard.test.mjs` | Runs `policy.mjs` on every case (`npm run test:guard`, on heavy). |

## Launch

```
pi -ne -e <checkout>/guard/pi-worker-guard.ts --no-mcp --provider flynn --model qwen3.8-27b-thinking --thinking high
```

- `-ne` stops Pi loading any other extension; `-e` loads only this guard.
- A missing or broken guard file makes Pi exit 1 before the session starts, so a worker never runs unguarded.
- Proof: `pi -ne -e <missing>.ts …` printed `Failed to load extension … Extension path does not exist` and exited 1.

## What it refuses

- **bash:** the first word of every command segment (split on `;`, `&&`, `||`, `|`, `&`, `( ) { }`, `$(` and newlines, with quotes treated as spaces) after stripping `NAME=value` and the wrappers `bash sh zsh dash ksh env exec xargs nohup time command builtin source . sudo nice timeout`.
  - Refused: `python*`, `pytest`, `py.test`, `pip*`, `uv`, `uvx`, `heavy`, `heavy-pool`, `shellcheck`, `unittest`, `node`, `ruby`, `perl`, `deno`, `bun`, `*-tests.sh`, `*_test.sh`, `*.py`.
  - **Beyond the hook:** `curl` and `wget`, always. No host allowlist exists yet; adding one needs a GA decision.
  - `bash -n` / `sh -n` (syntax check only) and reading files that mention these words stay allowed.
- **Other tools:** only `read`, `edit`, `write`, `grep`, `find`, `ls` are allowed; any other tool (MCP, codemode, extension tools) is refused.
- Any error while judging refuses the call.

## Known gaps (shared with the hook, kept for parity)

The guard judges words, not what bash will execute. These are allowed by both the hook and the guard:
`eval node -v`, `"no"de -v` (quotes become spaces, so the first word is `no`), `npm test` / `npx …` (run node indirectly),
a script written with `write` and run with `sh script.sh`, and Pi's own `!command` typed by a person in the editor (`user_bash`).
Closing them needs an OS-level sandbox or a shared rule change, for both the hook and the guard.
