# Contributing

Thanks for helping. This plugin registers the Pi coding agent in Daintree; most changes touch `plugin.json`, its tests or the fixtures in `fixtures/pi/`.

## Filing a good issue

We follow the same bar as Daintree's own [Filing a good issue](https://github.com/daintreehq/daintree/blob/develop/CONTRIBUTING.md#filing-a-good-issue). In short:

- **One problem per issue.**
- **Start with what you saw:** what you did, what happened, what you expected. Put a proposed fix at the end, marked as a suggestion.
- **Point at the code or the screen:** a file and line, or a terminal capture, beats a description.
- **Say what you ruled out**, and label a guess as a guess.
- **Give a reproduction:** plugin version, Daintree version, Pi version (`pi --version`), OS, display mode (`--tui-mode regular` or fullscreen) and pane size.
- **Correct the issue in the open** if your first idea turns out wrong.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue. Problems in Pi itself or in Daintree belong upstream.

## Changing detection patterns

State detection (working, boot, prompt, completion, session id) is checked against real Pi terminal captures. A pattern change needs:

1. A capture that shows the new or changed screen, with personal paths and names redacted (see `fixtures/pi/README.md`). `tools/capture-pi-fixtures.sh` and `tools/capture-pi-live-fixtures.sh` record one on macOS; they use macOS `script(1)`, whose arguments differ from util-linux `script`. On Linux, any recorder that keeps the raw terminal stream works (for example `script -q -c '<command>' <file>`); say in the fixture's `.json` which one you used.
2. A test in `test/pi-state-replay.test.mjs` that fails with the old pattern and passes with the new one.

## Before you open a pull request

```bash
npm ci
npm test                # guard and replay tests
npm run validate:known  # manifest validation (why: tools/validate-known.sh)
```

Keep each pull request to one change, and say in its description what you ran.

## License

By contributing you agree that your work is licensed under the [Apache License 2.0](LICENSE).
