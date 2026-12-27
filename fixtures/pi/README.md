# Pi terminal fixtures (real captures)

Raw PTY captures of the **installed Pi 1.11.0** running under a
**throwaway HOME with no credentials** (round 1, zero model calls) and
under the **real HOME with Pi's own configured provider** (round 2, one
short model call each) — collected for GitHub issue #3 ("Validate Pi
state detection against real terminal fixtures").

| fixture              | mode       | size | model calls | capture (UTC)    |
|----------------------|------------|------|-------------|------------------|
| `regular-12040`      | regular    | 120x40 | 0         | 2026-12-24T15:19Z |
| `regular-6020`       | regular    | 60x20  | 0         | 2026-12-24T15:20Z |
| `fullscreen-12040`   | fullscreen | 120x40 | 0         | 2026-12-24T15:21Z |
| `fullscreen-6020`    | fullscreen | 60x20  | 0         | 2026-12-24T15:22Z |
| `live-regular-12040` | regular    | 120x40 | 1         | 2026-12-24T16:14Z |
| `live-fullscreen-12040` | fullscreen | 120x40 | 1      | 2026-12-24T16:19Z |

Each `.raw` is the verbatim PTY master stream recorded by macOS
`script(1) -q` (ANSI escape sequences included — that is the point: the
replay test strips them exactly as Daintree does). Each `.json` records the
agent/host/terminal facts, the exact command and environment, the input
timeline, and byte/string offsets (`marks`) of the phase boundaries.

## Host facts (all fixtures)

- Pi: **1.11.0** (`pi --version`; banner `v1.11.0` in every capture)
- OS: macOS 26.6.2 (build 25G83), Darwin 25.6.0, arm64
- Recorder: `/usr/bin/script -q`, PTY winsize set with `stty` before `exec pi`
- Display mode: `--tui-mode regular` / `--tui-mode fullscreen`
- Model (live fixtures only): `qwen3.8-27b-thinking`, pinned on the command
  line with `--model <provider>/qwen3.8-27b-thinking`. The provider slug is
  an internal name and is **redacted to `provider`** in the streams and in
  the metadata below; the model id itself is kept (it is part of the
  fixture's provenance and the on-screen context/footer lines).

## Round 1: no-credential captures (0 model calls)

- Credentials: **none**. Throwaway HOME (`mktemp -d`), `env -i` scrubbed
  environment, `auth.json` empty. `fd`/`rg` were pre-stubbed in the
  throwaway HOME so Pi's first-run auto-provisioning did not download
  anything (no downloads, no npm installs).
- Scripted input timeline (identical for all four, ~48 s each, under the 60 s
  cap):

| t (s) | input            | screen observed                                    |
|-------|------------------|----------------------------------------------------|
| 0     | (launch)         | startup: alt-screen (fullscreen) / inline frame (regular), editor top border, `v1.11.0` banner line, `escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more`, `Press ctrl+o to show full startup help and loaded resources.`, `Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.` |
| ~10   | —                | `Warning: No models available. Use /login to log into a provider via OAuth or API key. See: …` (startup provider-error state, no credentials) |
| 12    | `hi`             | idle input: composer echo, context line `0.0%/0 (auto)` + `unknown` model, cwd line |
| 17    | Ctrl-C           | composer cleared (Pi advertises `ctrl+c/ctrl+d clear/exit`) |
| 22    | Esc              | no-op (no turn in flight) |
| 27    | `hi<Enter>`      | **provider error (no credentials)**: `Error: No API key found for the selected model.` + `/login` hint. Fails before any API call. |
| 33    | Esc              | cancel attempt on the error state (no turn in flight to cancel) |
| 38    | `/quit<Enter>`   | exit. Pi 1.11.0 prints **no** `pi --session …` resume hint in this scenario (no session file was even created in the throwaway HOME). |

`marks` (string offsets into the redacted `.raw` text): `composerEcho`,
`errorStart`, `quitTitle` — see each `.json`.

## Round 2: live captures (1 model call each)

Method (`tools/capture-pi-live-fixtures.sh`, provenance only): same
`script(1)` recorder, real HOME (Pi resolves **its own configured
provider** — no credential is read, printed, or copied by the capture),
`--session-dir <mktemp -d>` keeps every session file out of the real agent
directory (the session files for both ids were verified to exist in the
throwaway dir after each run; they are not committed).

- **`live-regular-12040`** (turn A, plain prompt): at t=8 the prompt
  `Reply with exactly this one line and nothing else: all good` is sent; the
  capture shows the **working state** (braille spinner + `Working` status
  line, repeated frames) and, after the one-line answer, the **completion
  footer** `↑2.9k ↓24 $0.000 1.1%/262k (auto) … qwen3.8-27b-thinking •
  medium`. At t=45 `/quit` exits and Pi prints, for this session **with
  content**:

  ```
  To resume this session:
  pi --session-dir /tmp/pi-live-sess --session 01a2a8d5-2b45-739b-812d-9bbf43aed917
  ```

  (session ids are random UUIDs — kept, they are part of the fixture).
  The `--session-dir` token is in the hint because the capture pinned an
  isolated session dir; with the **default session dir** (how Daintree
  launches pi — plugin.json command `pi --tui-mode regular`) the hint is the
  same line without that token, i.e. `pi --session <id>`. That plain form is
  derived from the captured hint, not directly captured (see NOT RUN).
- **`live-fullscreen-12040`** (turn B, one tool call + mid-turn cancel): at
  t=8 the prompt asks the model to run `sleep 20; echo done` with its bash
  tool (a harmless command that leaves time for the Esc). The capture shows
  the **tool-execution screen** (`$ sleep 20; echo done` / `done` /
  `Took 20.0s`), then the spinner running again for the turn's final
  response; at t=32 **Esc aborts the in-flight turn** → `Operation
  aborted`; the token/cost footer renders after the aborted turn too
  (`↑2.9k ↓61 $0.000 …`); at t=45 `/quit` prints the same resume-hint shape
  for this session.

`marks` (string offsets, self-verified by the test against each mark's
phrase): `composerEcho`, `workingStart`, `completionFooter`,
`quitTitle`, `resumeHint` (A); plus `toolStart`, `toolDone`, `cancel` (B) —
see each `.json`.

## Round 3: unsent drafts (0 model calls)

Method (`tools/capture-pi-draft-fixtures.sh`, provenance only): the round 1
setup (throwaway HOME, `env -i`, fd/rg stubbed, `script(1)`), regular mode,
120x40. Enter is never pressed, so nothing is submitted.

- **`drafts-regular-12040`**: at t=12 a made-up line of about 290 characters
  is typed and wraps over three editor rows; Ctrl-C clears it. At t=21 two
  made-up lines are typed, joined by Ctrl-J (Pi's newline key); Ctrl-C clears
  them. Ctrl-D on the empty editor exits. The drafts' text is in the
  `.json` (`drafts`).

Each draft is sent in one write, so Pi draws it in one frame; the capture has
no character-by-character typing. The replay test reads the screen at every
escape-sequence boundary, as Daintree reads its buffer even in the middle of
a synchronized update (`ESC[?2026h` … `ESC[?2026l`): while each draft is on
screen every reading is typed, never empty, and once Ctrl-C's redraw has
finished the editor reads empty. During that redraw the readings pass
through shorter typed text and empty.

## Round 4: Pi 1.12.0 next to a Pi 1.11.0 control, on Linux (0 model calls)

`linux-1120-*` (Pi 1.12.0) and `linux-1110-*` (Pi 1.11.0, the control) were
captured in one run of `.github/workflows/pi-capture.yml`, started by hand, on a
GitHub-hosted `ubuntu-latest` runner: each version installed from the npm
registry by exact version with `--ignore-scripts` after an integrity check,
a throwaway HOME, no credentials, made-up text, and Enter never pressed
(`PI_NO_ENTER=1`). Each version has three captures at 120×40:

| Fixture | Input |
|---|---|
| `linux-<v>-regular-12040` | `hi`, Ctrl-C; Esc; `hi` with Ctrl-C in one write; Esc; Ctrl-D |
| `linux-<v>-fullscreen-12040` | the same, in `--tui-mode fullscreen` |
| `linux-<v>-drafts-regular-12040` | the Round 3 drafts: the long wrapping line, Ctrl-C; two lines joined by Ctrl-J, Ctrl-C; Ctrl-D |

Differences from the macOS fixtures, so a result is read against the right
baseline:

- **System:** Linux and util-linux `script(1)`, not macOS. The control
  capture of 1.11.0 in the same run tells a difference that comes from the
  version apart from one that comes from the system.
- **No submit:** nothing is sent, so there is no provider error and no
  `errorStart` or `quitTitle` mark. The one mark, `idle`, is the end of the
  first frame that shows the whole startup help, before any key is typed. Pi
  draws an empty editor and the context row first, then the startup help.
- **The second `hi`** arrives in the same write as its Ctrl-C, so Pi may never
  draw it; the tests require one empty → `hi` → empty cycle.
- **Paths:** Pi's own docs path in the startup warning is the runner's install
  folder (`/home/runner/work/_temp/pi-<v>/prefix/...`), not a home folder.
- **Cleaning:** only util-linux `script(1)`'s own header and footer lines were
  removed; nothing else needed redacting.

The tests run the same checks on both versions: the version banner, every
`bootCompletePattern` on the startup stream and a booted rendered screen,
`promptPatterns` and `detectPrompt` on the idle context row, no working
state at any chunk boundary or on the rendered screens, no completion, and
the `pi-editor` reader: empty, then `hi`, then empty; and both drafts read as
typed at every escape-sequence boundary while on screen, and empty once
cleared.

## Redactions

Rounds 1 and 3: throwaway HOME path → `/tmp/pi-fx-home`; `/Users/<username>` →
`/Users/pi-user` (appeared only in Pi's own `/login` help paths inside
warning/error text).

Round 2 (verified after redaction: no username, hostname, email, `/Users/`
path, or temp suffix in any `.raw`):

- throwaway cwd dir → `/tmp/pi-live-home`
- throwaway session dir → `/tmp/pi-live-sess`
- provider slug → `provider` (internal name)
- installed skill names in the `[Skills]` startup block → `skill` (the list
  may include internal tools; the names are irrelevant to state detection)

## NOT RUN (deliberately; reported as node:test skips, never passed)

- **Daintree runtime replay** (real `AgentPatternDetector`/`ActivityMonitor`
  + `@xterm/headless` grid): needs
  a Daintree checkout with node_modules; the visible-rows path here uses the
  documented minimal PTY grid emulator.
- **The default-session-dir hint form**: both live captures pinned an
  isolated session dir (capture rule: sessions stay out of the real agent
  directory), so the captured hint carries a `--session-dir` token. The
  production form `pi --session <id>` is derived from the captured hint by
  removing that token; capturing it directly would require a session inside
  the real agent directory, which the capture rules forbid.
- **Stale working border in regular mode**: in `live-regular-12040` the
  spinner's frame line is NOT rewritten when the turn completes (the answer
  and the new frame are drawn below it), so the physical screen keeps
  showing `── ⠧ Working ──` as history above the current frame until `/quit`.
  Daintree's raw last-10-raw-lines window still reads working at the quit
  boundary (verified per fixture), and its wider visible-lines window (15
  rows) would include the stale line in this 40-row pane; the 10-line
  rendered-window port reads none. Recorded as a real-world case for
  Daintree's busy-TTL / visible-rows handling; the fullscreen raw-path
  degradation (stale spinner in the newline-free stream until the post-quit
  LFs arrive) is asserted in the test as well.

## Replay

`test/pi-state-replay.test.mjs` (`node --test`) feeds these raw fixtures
through Daintree's matching rules (ported from a Daintree checkout, with the differences listed in the test's header,
at commit `1ad8463f3d`; daintreehq/daintree develop
`b4c6f5a12975afa5efa7f7bc380ee2428fafa476` was re-checked against the port
for lastLinesOffset and detectPrompt): `stripAnsi`, the last-`scanLineCount`-
lines window with OSC-safe widening, case-insensitive pattern compilation, and
the prompt/boot/completion line scans — plus a minimal PTY grid emulator for
visible-rows path, split-chunk replay, negative controls, and the session-id
matcher's decision (declared pattern ↔ hint present in the fixtures, with
the declared pattern proven to extract the live session id from BOTH the
captured hint verbatim and the derived plain form, compiled with `"gd"`
the way Daintree does).

## Pane restore, Pi 1.12.0 (linux-1120-sessions)

Recorded by the hand-started pi-capture workflow on GitHub's throwaway runner with tools/capture-pi-session-fixtures.sh: a throwaway HOME, no credentials, and a made-up model server on 127.0.0.1 that answers with one fixed made-up sentence; all text is made up. Each .raw is one script(1) recording and holds its command and exit code. summary.txt lists the 14 checks (all PASS); server.log shows the three made-up messages and nothing else.

- untouched-*: a pane nobody typed in. The old restore args (--session <id>) end it with "No session found"; the new ones (--session-id <id>) start it empty.
- used-*: a pane with one message. Both args reopen it with that message.
- other-*: a conversation under another folder. The new args open an empty pane in the pane's folder; after one message there, the id alone opens the new one, and the old conversation opens by its file path, unchanged.

The paths under /tmp/pi-sess.* are the runner's throwaway folders.
