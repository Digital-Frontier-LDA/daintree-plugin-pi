---
description: How to drive the Pi coding agent (pi.dev) from the command line — headless one-shot runs, session resume, models, and MCP.
---

# Operating Pi

Pi is a terminal AI coding agent (like Claude Code) with built-in `read`, `bash`,
`edit` and `write` tools. Its CLI binary is `pi`. Use it to delegate self-contained
coding tasks; it runs to completion and reports results in its output.

## One-shot (headless) runs — preferred for automation

```bash
pi -p "Fix the failing test in src/foo.test.ts"
pi -p --model "anthropic/claude-sonnet-4-5" "Refactor the auth module"
pi -p --provider openai --model gpt-4o "Summarize this repo's architecture"
pi -p -- "A prompt that starts with a dash"   # -- ends option parsing
pi -p @README.md "Turn this into a checklist"  # @paths attach files
```

- `-p` / `--print` processes the prompt and exits; no interactive session.
- Exit status 0 on success; the final assistant message is the last output.
- `--model` takes `provider/model` (or a fuzzy pattern); `pi --list-models` shows
  what is configured. `--provider` restricts which provider a pattern may match.
- `--thinking <level>` sets the reasoning level (off|minimal|low|medium|high|xhigh|max).
- `--no-session` keeps the run from being saved; `--no-tools` disables all tools.
- `--approve` trusts project-local Pi resources (`.pi/`) for the run; `--no-approve`
  ignores them. Project folders with `.pi` resources ask for trust otherwise.

## Interactive sessions (PTY work, or long tasks you may return to)

```bash
pi                      # new interactive session in the current directory
pi "initial prompt"     # interactive with a first message
pi --continue           # reopen the most recent session for this directory
pi --resume             # interactive session picker
pi --session <id>       # open a session by full/partial id or file path
pi --fork <id>          # fork a session into a new one in this directory
```

On exit Pi prints the resume hint:

```
To resume this session:
pi --session <session-id>
```

## Sessions

- Stored under `~/.pi/agent/sessions/<cwd-slug>/` as JSONL files; each records its
  working directory and never changes it. `--session-id <id>` opens the directory's
  existing session with that id, creating it otherwise (stable id across relaunches).
- Daintree restores a Pi pane with `--session-id <id>`. A pane nobody typed in, or
  one whose conversation is stored under another folder, comes back as an empty
  conversation. The old conversation's file is untouched: find it with
  `grep -l '"type":"session".*"id":"<id>"' ~/.pi/agent/sessions/*/*.jsonl` (a custom
  session folder is flat: `<folder>/*.jsonl`; take the file whose first line names
  the old folder as `cwd`) and open it with `pi --session <path>`. Do not rely on
  `pi --session <id>`: once one message is typed in the empty conversation, the id
  opens that one instead.
- `/session` inside a session shows file, id, message count, tokens and cost.
- Sessions compact automatically near the model's context limit (history summarized,
  original entries retained).

## Auth and configuration

- User config lives in `~/.pi/agent/` (`settings.json`, `models.json`, `mcp.json`,
  `auth.json`). Project config lives in `.pi/` and loads only after the folder is
  trusted.
- Provider API keys come from environment variables (e.g. `ANTHROPIC_API_KEY`) or
  `pi auth <command>` (login, print-api-key, readiness check).
- `pi mcp add <name> -- <command>…` adds a stdio MCP server (user-level; `--local`
  for the project); `pi mcp list` shows connection state and tools. `/mcp` inside a
  session manages connections live.

## Running Pi as a Daintree worker

- Daintree tracks a Pi pane through this plugin's `detection` block: the spinner
  line means working, the context footer before the first reply means a prompt, and
  the `↑… ↓… $…` usage footer after a reply means completed. None of these says
  whether the editor is empty: the footer stays on screen while a draft is typed.
- This plugin declares Daintree's `pi-editor` input reader, so Daintree 0.55
  reads the rows between Pi's two lowest rules and can report the editor empty
  or typed. At a non-default `editorPaddingX` a blank editor reads `unknown`; with
  `showHardwareCursor` every editor reads `unknown`. Treat a done handback as proof the marker printed, not
  that the pane is idle.
- **Close a Pi pane only when it is both finished and yours.** Both halves are
  required; failing either one keeps the pane open. `tools/close-gate.mjs` in the
  plugin repo is the tested reference for this rule.
  - *Yours:* this conversation's own `agent.launch` returned this exact panel id,
    you recorded its incarnation then, `terminal.getStatus` still shows that
    `agentIncarnation`, and the id is in `terminal.list({ owned: true })` read
    just before closing.
    Close it only through the ownership-enforcing route (`terminal.closeOwned`),
    never a route that can close other sessions' panes. Don't
    rely on a refusal to stop you: a Help Assistant's `terminal.close` can close a
    panel it doesn't own when confirmations are off.
  - *Finished:* `terminal.getStatus` shows a saved `lastHandback` with
    `report: "done"` whose `submissionToken` matches the latest assignment you
    sent or queued to that pane. A handback to the launch prompt has no
    `submissionToken`; it counts only when that prompt asked for a handback, you
    sent nothing to the pane after the launch, its `observedAt` is later than
    the launch, and the status read is this pane's own. The agent isn't working; nothing is pending (no
    unresolved work, question, approval, queued or typed input, Decisions item or
    Driver claim); and two screen reads at least two seconds apart both show the rows between the two lowest rules blank and
    are otherwise unchanged.
  - Anything ambiguous, or a refused close, goes to the person's review. Never
    retry a refused close, and never close another session's pane.
  - After closing, confirm the panel left the owned list and its process exited.
- Pi panes another session launched and can no longer close go to the person:
  from Daintree 0.55, an Assistant can hand them to Canopy's Trash review
  (daintreehq/daintree#18496), where the person ticks and trashes them. Never close a Pi pane you did not launch:
  `terminal.closeOwned` refuses it, and a route that would not refuse it must not
  be used for it.
- Do not pass `--continue`, `--session` or `--session-id` in a Daintree launch's
  flags: Daintree already adds `--session-id <uuid>` to every Pi launch, and Pi
  fails to start with the pair; Daintree refuses a launch whose flags add
  `--continue`. Resume through Daintree's own session resume instead.
- This plugin declares no `promptHintPatterns`. Daintree matches a hint against
  the last screen lines even when the editor holds a draft, and nothing outside
  Pi's editor differs between a blank editor and a draft, so any hint would report
  a drafting pane as waiting on an empty prompt. `test/detection.test.mjs` keeps
  that true.

## Gotchas

- Pi does not prompt for per-tool approval: with the permissions of the launching
  user it edits and runs things without asking. Run untrusted work isolated.
- `pi -p` runs use the configured model's normal allocation; pick small/cheap models
  for throwaway tasks.
- A session cannot follow a moved project folder; opening it from another directory
  asks whether to continue there or fork.
