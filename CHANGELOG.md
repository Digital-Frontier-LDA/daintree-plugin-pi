# Changelog

## 0.5.0

Needs Daintree 0.55.0 or newer.

- **Pi's editor is read.** The plugin declares Daintree's `pi-editor` input
  reader, so Daintree can tell an empty Pi editor from one with a draft in it
  (a long wrapping draft and a draft with a line break included), where it
  used to report "unknown". Limits are in the README.
- **Pane restore.** Daintree now restores a Pi pane with `--session-id <id>`
  instead of `--session <id>`. A pane nobody typed in comes back as an empty
  pane instead of closing with "No session found"; a used pane reopens its
  conversation as before. A pane whose folder moved comes back empty in its
  new folder; its old conversation is untouched and opens with
  `pi --session <path of its file>` (see "Pane restore" in the README).
- **`--continue` in launch flags is refused.** Daintree turns down a launch
  whose flags add `--continue`, with a message that says why. Before 0.5.0
  that launch started and Pi then exited.
- Checked against Pi 1.11.0 and 1.12.0.

To go back, reinstall the 0.4.0 `.dntr` from its release.

## 0.4.0

Needs Daintree 0.55.0 or newer.

- Resume also finds the session when Pi prints `--session-dir`.
