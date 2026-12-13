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
| `contributes.agents` → `pi` | Named, selectable agent: `pi` in the launch menu and composer agent picker. Launches with `--tui-mode regular` so pi renders inline like the built-in agents — output flows into Daintree's scrollback, native scrolling works, and the viewport-based state detection reads the same bottom rows as for Claude/Codex. Fullscreen remains available by editing the agent's launch args or pi's own settings. |
| `packages.npm` / `nativePaths` | Found even when `pi` isn't on Daintree's inherited PATH: npm-global `@earendil-works/pi-coding-agent`, and the `pi.dev` installer location `~/.pi/agent/bin/pi` (`%USERPROFILE%\.pi\agent\bin\pi` on Windows). |
| `executableNames` | Typing `pi` in a plain terminal pane promotes it to the Pi agent (name, icon, detection states), like built-ins. |
| `detection` | Working (Braille-spinner `Working`/`Retrying`/`Compacting`/`Summarizing` line), boot-complete (startup help lines), ready/waiting (context-usage footer `0.0%/262k`), completed (post-turn usage footer `↑n ↓m … $cost`). Patterns were captured from a live pi 1.9.0 TUI. |
| `resume` | Panes reopen their own conversation after restart/crash: Daintree mints an id at launch (`--session-id <id>`), teardown scrapes `pi --session <id>` from the `/quit` output as a fallback, and `--continue` reopens the latest session when no id exists. |
| `initialPromptForm` | A launch with an initial message passes it as pi's positional prompt (`pi "…"`) interactively, or via `--print` headless (marked *exits-after-reply*). |
| `inputLine` → `pi-editor` (0.2.0, Daintree ≥ 0.55.0 / #18491) | Daintree reads pi's editor line — the typed text and drawn cursor — directly from the terminal, so the composer mirrors what pi sees while you type. |
| `supportsContextInjection` | Daintree's copy-tree context injection targets Pi. |
| `iconId` | Ships pi.dev's logo (`icons/pi.svg`); Daintree renders it as a mask tinted with the agent colour `#F09082`. |
| `contributes.skills` → `operating-pi` | Teaches the other agents in your terminals how to drive pi from the shell (`pi -p`, sessions, models, MCP). |

## Compatibility matrix

| Daintree host | Plugin release | Notes |
| --- | --- | --- |
| 0.50.0 – 0.54.0 | **0.1.0** | The v0.54.0 manifest schema is strict (`additionalProperties: false`) and does not know `inputLine`, so 0.1.0 stays the ceiling for these hosts. |
| ≥ 0.55.0 / develop with [daintreehq/daintree#18491](https://github.com/daintreehq/daintree/pull/18491) (`49a3d821`) | **0.2.0** | Adds `contributes.agents[0].inputLine = { reader: "pi-editor" }` — Daintree reads pi's editor line (typed text + cursor) directly instead of scraping scrollback. `engines.daintree: ">=0.55.0"` makes the host reject 0.2.0 pre-#18491 instead of installing a manifest it can't parse. |

0.2.0 pairs with **Pi 1.10.0+**, whose editor defaults to `editorPaddingX: 0` (the reader depends on text starting at column 0) and draws its own cursor — both are requirements of the `pi-editor` reader.

## Requirements

- Plugin **0.1.0**: Daintree **≥ 0.50.0** (enforced by `engines.daintree`; older hosts reject the manifest).
- Plugin **0.2.0**: Daintree **≥ 0.55.0** (needs the #18491 `inputLine` schema; older hosts reject it) and Pi **≥ 1.10.0**.
- The Pi CLI installed and authenticated — `curl -fsSL https://pi.dev/install.sh | sh`
  or `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`, then
  `pi auth` / provider env vars. Node ≥ 22.19.

## Install

Dev loop (from this directory, with Daintree running):

```bash
npm install
npm run package      # → digitalfrontier.pi-0.2.0.dntr
npm run install:plugin   # loads it into the running Daintree
# or iterate with hot reload:
npm run dev
```

The npm `daintree-plugin` CLI (0.1.0) still bundles a manifest schema that
predates Daintree 0.50's plugin-agent fields and refuses this manifest, so until
the CLI catches up use `npm run package:fallback` — it zips exactly the files the
packager would ship (`.dntr` is a plain zip; the host validates the manifest at
install time and is the authoritative gate).

Or install `digitalfrontier.pi-0.2.0.dntr` from the plugin manager
(Settings → Plugins → Install plugin → Install from file).

The install confirms the `agent:register` capability — the only thing this plugin
does is describe an external CLI; it ships no worker code (`main` is absent; every
contribution is static manifest data).

## Release and catalog listing

Pi is already available on npm as `@earendil-works/pi-coding-agent`. The plugin is a separate `.dntr` release asset.

1. Build the archive from this directory. Use the same fallback packaging file list until the npm packager supports all manifest fields:

   ```sh
   zip -q -X -9 -FS digitalfrontier.pi-0.2.0.dntr plugin.json icons/pi.svg skills/operating-pi.md README.md LICENSE
   unzip -t digitalfrontier.pi-0.2.0.dntr
   shasum -a 256 digitalfrontier.pi-0.2.0.dntr > SHA256SUMS
   shasum -a 256 -c SHA256SUMS
   ```

2. Publish the exact archive and `SHA256SUMS` as assets on a `v0.2.0` GitHub release (alongside the `v0.1.0` asset, which stays for Daintree 0.50.0–0.54.0). The release repository must be public so Daintree can fetch it without credentials. If this repository stays private, use a public distribution repository with the plugin manifest, icon, skill, README, and license.
3. Install from the versioned release URL in Daintree. Verify that Pi appears in the agent picker, starts with the Pi icon, and can resume the same session.
4. Open a PR to Daintree's `develop` branch adding an entry to `plugins/catalog.json`. Copy `id: digitalfrontier.pi`, `version: 0.2.0`, and `capabilities: ["agent:register"]` from the archive manifest. Set `repo` to the public distribution repository, `url` to the versioned `.dntr` asset, and `sha256` to the digest of the published bytes. [Daintree listing guide](https://github.com/daintreehq/daintree/blob/develop/plugins/README.md#proposing-a-listing)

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

The detection patterns track pi's interactive TUI (pi 1.9.0–1.9.1 at time of writing, both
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
