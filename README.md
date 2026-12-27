# daintree-plugin-pi

`digitalfrontier.pi` — a Daintree plugin that registers the [Pi](https://pi.dev)
coding agent as a **first-class agent** in Daintree, without any change to Daintree
itself. Pi appears in the launch menu next to Claude and Codex, with its own mark,
live working/waiting/completed state, and conversation resume.

Built against the plugin-agent features that landed in Daintree 0.50
(daintreehq/daintree#16468, #16469, #16404): off-PATH CLI discovery, terminal
promotion, initial-prompt forms, and launch-assigned session ids.

## What it contributes

| Contribution | Effect |
| --- | --- |
| `contributes.agents` → `pi` | Named, selectable agent: `pi` in the launch menu and composer agent picker. Launches with `--tui-mode regular` so pi renders inline like the built-in agents — output flows into Daintree's scrollback, native scrolling works, and Daintree reads its state from the terminal output. In a tall pane the regular-mode frame is drawn near the top, so the bottom-rows window can miss the footer; the raw-output path still sees it (see `fixtures/pi/README.md`). Fullscreen remains available by editing the agent's launch args or pi's own settings. |
| `packages.npm` / `nativePaths` | Found even when `pi` isn't on Daintree's inherited PATH: npm-global `@earendil-works/pi-coding-agent`, and the `pi.dev` installer location `~/.pi/agent/bin/pi` (`%USERPROFILE%\.pi\agent\bin\pi` on Windows). |
| `executableNames` | Typing `pi` in a plain terminal pane promotes it to the Pi agent (name, icon, detection states), like built-ins. |
| `detection` | Working (Braille-spinner `Working`/`Retrying`/`Compacting`/`Summarizing` line), boot-complete (startup help lines), ready/waiting (context-usage footer `0.0%/262k`), completed (post-turn usage footer `↑n ↓m … $cost`). Patterns are checked against real Pi 1.11.0 terminal captures in `fixtures/pi/` (`test/pi-state-replay.test.mjs`). |
| `resume` | Panes reopen their own conversation after restart/crash: Daintree mints an id at launch and restores the pane with the same `--session-id <id>`, which opens the pane folder's session with that id or creates it. A pane nobody typed in therefore comes back as an empty conversation instead of failing to start (Pi writes no session file before the first message). `--continue` reopens the latest session only for panes saved without an id. See [Pane restore](#pane-restore). |
| `initialPromptForm` | A launch with an initial message passes it as pi's positional prompt (`pi -- "…"`) interactively, or via `pi --print -- "…"` headless (marked *exits-after-reply*). The `--` ends option parsing, so a prompt that starts with `-` still arrives as text. Daintree 0.55 refuses a launch that has both a prompt and extra launch flags, because it adds those flags after the prompt. |
| `inputLine` → `pi-editor` | Daintree reads Pi's editor, the rows between its two lowest rules, with the reader Daintree 0.55 ships for Pi, so a pane can report its input line as empty instead of always `unknown`. Daintree reads an empty editor from Pi's drawn cursor at the default `editorPaddingX` 0; at another padding a blank editor reads `unknown`, and with `showHardwareCursor` Pi draws no cursor, so every editor, blank or typed, reads `unknown`. |
| `supportsContextInjection` | Daintree's copy-tree context injection targets Pi. |
| `iconId` | Ships pi.dev's logo (`icons/pi.svg`); Daintree renders it as a mask tinted with the agent colour `#F09082`. |
| `contributes.skills` → `operating-pi` | Teaches the other agents in your terminals how to drive pi from the shell (`pi -p`, sessions, models, MCP). |

## Pane restore

Daintree restores every Pi pane with the id it assigned at launch,
`pi --session-id <id>`. Pi looks for that id only in the pane folder's own
sessions:

- **A pane nobody typed in** comes back as a new, empty conversation under the
  same id. Before 0.5.0 such a pane failed to start on restore ("No session
  found").
- **A pane that was used** reopens its own conversation, as before.
- **A pane whose conversation is stored under another folder** (for example
  after the worktree moved) also comes back **empty**. Your conversation is not
  lost: its file is untouched in Pi's session folder. Open it by its file; the
  id alone stops finding it as soon as one message is typed in the new empty
  conversation, because the empty one then has a file with the same id.
  1. Find the file by the pane's session id (shown by `/session` in Pi). Only
     a session's first line has `"type":"session"` with its id:
     `grep -l '"type":"session".*"id":"<id>"' ~/.pi/agent/sessions/*/*.jsonl`
     (with `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` or `sessionDir`,
     search `<that folder>/*.jsonl` instead). Of two files, the old
     conversation is the one whose first line names the old folder as `cwd`.
  2. Open it: `pi --session <path to that .jsonl file>`. Pi reopens it in
     its own folder; if that folder no longer exists, Pi asks whether to
     continue in the current folder.

**`--continue` in your own launch flags is refused.** Because restore and
launch use the same `--session-id`, Daintree refuses a Pi launch whose own
flags add `--continue`, with a message that says why. Before 0.5.0 that launch
started and Pi exited at once ("--session-id cannot be combined with
--continue"). Resume a pane through Daintree, or open a known conversation by
its id or file.

What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## Requirements

- Daintree **≥ 0.55.0** (`engines.daintree`; an older Daintree still installs the plugin but warns when it loads it). Daintree 0.54 adds extra launch flags after the prompt, where Pi would read them as message text; 0.55 refuses that launch instead.
- The Pi CLI installed and authenticated — `curl -fsSL https://pi.dev/install.sh | sh`
  or `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`, then
  `pi auth` / provider env vars. Node ≥ 22.19.

## Install

Dev loop (from this directory, with Daintree running):

```bash
npm install
npm run package      # → digitalfrontier.pi-0.5.0.dntr
npm run install:plugin   # loads it into the running Daintree
# or iterate with hot reload:
npm run dev
```

The npm `daintree-plugin` CLI (0.1.0) still bundles a manifest schema that
predates Daintree 0.50's plugin-agent fields and refuses this manifest, so until
the CLI catches up use `npm run package:fallback` — it zips exactly the files the
packager would ship (`.dntr` is a plain zip; the host validates the manifest at
install time and is the authoritative gate).

Or install `digitalfrontier.pi-<version>.dntr` from the plugin manager
(Settings → Plugins → Install plugin → Install from file).

The install confirms the `agent:register` capability — the only thing this plugin
does is describe an external CLI; it ships no worker code (`main` is absent; every
contribution is static manifest data).

## Release and catalog listing

Pi is already available on npm as `@earendil-works/pi-coding-agent`. The plugin is a separate `.dntr` release asset.

1. Set the same version in `plugin.json` and `package.json`, merge to `main`, then push a tag `v<version>` on that commit.
2. The release workflow (`.github/workflows/release.yml`) runs the tests, builds `digitalfrontier.pi-<version>.dntr` with `tools/package-release.sh` (`plugin.json` first, as Daintree requires) and `SHA256SUMS`, and attaches both to a draft release. A maintainer checks it and publishes it. To build the same files locally: `npm run package:release` (writes `dist/`).
3. Install from the versioned release URL in Daintree. Verify that Pi appears in the agent picker, starts with the Pi icon, and can resume the same session.
4. Open a PR to Daintree's `develop` branch adding an entry to `plugins/catalog.json`. Copy `id: digitalfrontier.pi`, `version`, and `capabilities: ["agent:register"]` from the archive manifest. Set `repo` to the public distribution repository, `url` to the versioned `.dntr` asset, and `sha256` to the digest of the published bytes. [Daintree listing guide](https://github.com/daintreehq/daintree/blob/develop/plugins/README.md#proposing-a-listing)

## Known limits (plugin tier, by design)

- **No launch-time MCP injection.** Daintree's per-launch MCP formats
  (`launchMcp`) exist for the built-in CLIs only; none fits pi's config model, so a
  Pi pane does not automatically receive Daintree's orchestration server or plugin
  MCP endpoints. If you want them, add Daintree's MCP endpoint to pi yourself
  (`pi mcp add …` — user-level `~/.pi/agent/mcp.json`) with whatever URL/bearer your
  Daintree exposes.
- **No `permissionBypassArgs`.** Pi deliberately does not prompt per tool call
  (see pi's security docs), so there is nothing to bypass; Pi is simply skipped by
  Daintree's *Skip permission prompts* switch.
- **Icon is tinted.** Daintree draws plugin SVGs as CSS masks, so the three-colour
  logo renders as a monochrome `#F09082` mark.

## Maintenance

The detection patterns track pi's interactive TUI (checked against pi 1.11.0 captures in `fixtures/pi/`, both
`--tui-mode regular` and fullscreen): the spinner frames are pi-tui's `DEFAULT_FRAMES`
Braille set, the working line is `── ⠦ Working ──`, the idle footer is `0.0%/262k (auto)`,
the post-turn footer is `↑2.8k ↓63 … $0.000 …` (token counts render with a `k` suffix
above 1000, which the completion pattern accounts for), and quit prints
`To resume this session:`. The host compiles `sessionIdPattern` with `gd` flags and
searches the teardown buffer, so it must stay **unanchored** — a `^` anchor can never
match (no `m` flag) and would silently break resume scraping. If a pi release changes
any of these, update `detection`/`resume` in `plugin.json`, repackage, and reinstall. `npm run validate` runs the `daintree-plugin` CLI; note
the npm CLI (0.1.0) lags the host schema — the running Daintree is the authoritative
gate and reports manifest errors at install time.
