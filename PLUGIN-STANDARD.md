# Daintree agent-CLI plugin standard (P8, D-20261216-50)

This is the bar every Digital Frontier Daintree agent plugin must meet before release. It is taken from the Pi plugin (`digitalfrontier.pi`: PR #8 close guidance, PR #9 guard, the hkzbqj/7fcwt9 build proof, the vs4efv/nos3en canaries). Tick every line, or record why it doesn't apply in the PR body. A line nobody can prove counts as not done.

## 0. Eligibility (decide before writing code)
- [ ] **Not a Daintree built-in agent id.** Daintree refuses a plugin agent whose id collides with a built-in (docs: https://daintree.org/docs/plugins/manifest, "Validation"). As of 0.54.0 the built-ins are claude, opencode, aider, gemini, antigravity, codex, grok, cursor, copilot, goose, amp, crush, qwen, kimi, interpreter, mistral and kiro.
- [ ] **Keyless Flynn route possible.** The CLI can point at an OpenAI- or Anthropic-compatible base URL and a model id (`https://api.flynn.digitalfrontier.so`, `qwen3.8-27b-thinking`, high effort or above). It must also be able to get its key at runtime from outside the plugin (a Keychain helper, a key command, or an env var set only by the launcher's helper). If the CLI can only take a key typed into its config or a vendor login, it is not eligible.
- [ ] **A guard hook we control exists.** The CLI must offer a tool-call hook, an extension or a permission policy that can refuse a shell command before it runs, and it must fail closed when the guard is missing. Cite the source file and line.
- [ ] **Maintained and pinned.** It must have a release within the last 90 days, a public package identity (npm or PyPI) or a native installer, and a license recorded. Pin the exact CLI version and source commit in `EVIDENCE.md`.

## 1. Manifest (`plugin.json`)
- [ ] `$schema` points at Daintree's plugin schema. `name` is `digitalfrontier.<id>`, `version` is semver, and `engines.daintree` is the oldest release that accepts every field used. Use no field that the current fleet release (0.54.0) rejects, and no `inputLine` until a release ships it.
- [ ] The only capability is `["agent:register"]`: no MCP, panels, settings, `main` or install actions.
- [ ] `command` is a bare binary name. `packages` and `nativePaths` are passive discovery only and never install anything. Include `executableNames`.
- [ ] Every `detection` pattern (`primaryPatterns`, `bootCompletePatterns`, `promptPatterns`, `completionPatterns`, confidences, `scanLineCount`) is grounded in the CLI source at the pinned commit, with `file:line` cited in `EVIDENCE.md`. Never guess a pattern. Leave a state undetected rather than fake it.
- [ ] Declare `resume` only if the CLI really resumes. If it uses `assignSessionIdArgs`, document that a caller passing a resume flag (`--continue` and the like) conflicts with the id Daintree assigns (see 9ig5uw, daintreehq/daintree#18512).
- [ ] `initialPromptForm` is set for each mode the CLI supports, with any caveat noted (for example `exits-after-reply`).
- [ ] The icon is an SVG we have the right to ship.
- [ ] There is a skill file `skills/operating-<id>.md`, and its close guidance matches §4.

## 2. Guarded launch
- [ ] A guard file is loaded through the CLI's own mechanism (for Pi, an extension loaded with `-e`).
- [ ] It ports the deny list and logic of `~/.daintree/ga-shared/policy/no-interpreter-hook.sh` (sha `1da32ec5…`) and the 10 deny rules of `policy/qwen-worker-settings.json` (`90c70ea4…`). It also refuses `curl` and `wget` to unknown hosts.
- [ ] It fails closed. A missing, unreadable or corrupt guard stops the CLI before any model call. Any error inside the guard refuses the tool call. Tools outside an allowlist are refused.
- [ ] **Parity test:** every case in the hook's selftest gives the same verdict through the guard as through the real hook. Known gaps that both share are listed in `guard/README.md`.
- [ ] **Mutation check:** at least two deliberately weakened guards (for example, remove the deny list, remove fail-closed) each fail the suite.

## 3. Keyless Flynn/Qwen preset
- [ ] The launch flags or per-host config select provider Flynn, model `qwen3.8-27b-thinking` and effort high or above, with no fallback model.
- [ ] No key, ever, in the manifest, the repo, the preset, argv or a committed config. The key comes from the host's reviewed helper at runtime.
- [ ] The per-Mac setup is written as a recipe in `ga-shared/handoffs/`: paths, sha256 of every pinned file, mode 0444, and a verification step. Model on `pi-guard-install-recipe.md`.
- [ ] A live check reads the effective model and effort from the CLI's own screen or status, not only from the flags.

## 4. State, handback and close
- [ ] Daintree reads working and waiting correctly, prints the done marker, and records `lastHandback`. Prove it in one canary, with the screen saved.
- [ ] Add no prompt hints that would make a typed draft read as a blank editor (the PR #8 lesson). A test enforces this.
- [ ] The skill's close rule matches PR #8. Close only when both of these hold:
  - **Own launch:** the exact `terminalId` and incarnation are your own launch, the pane is in `terminal.list({owned:true})`, and you close through `terminal.closeOwned`.
  - **Finished:** the `done` handback token matches your latest send, and nothing is pending.

  Anything else goes to the person.

## 5. Tests
- [ ] There are offline `node --test` suites for:
  - manifest validation against the schema;
  - detection against fixtures (real screens from the canary, anonymised, plus source-derived lines);
  - guard parity;
  - one test per close-gate refusal.
- [ ] Never run them on the Mac (no interpreter on the Mac). Run them on heavy at the exact head, twice, with the run ids and counts in the PR.
- [ ] Every mutant is caught, and the PR lists which test catches which.

## 6. Build, release, catalog
- [ ] `.dntrignore` keeps evidence, fixtures, tests and `node_modules` out of the package.
- [ ] **Deterministic `.dntr`:** fixed file timestamps and file order. Two builds give the same sha256, and `SHA256SUMS` is committed at the tagged commit (the hkzbqj lesson: an untracked checksum can't be reproduced).
- [ ] A GitHub release and tag carry the `.dntr` and `SHA256SUMS`.
- [ ] The `daintree-plugin-catalog` entry is added through its own reviewed PR.

## 7. Process
- [ ] Work happens on a branch and goes up as a draft PR. Commits are authored `Jonathan Borduas <10748104+jobordu@users.noreply.github.com>` (D-20261216-47).
- [ ] The heavy pre-run proof at the exact head is in the PR before it's marked ready, and there is one push after it.
- [ ] Sentinel gives FINAL, and the Codex or council delta review is done. Agents never approve, dismiss Sentinel, re-trigger it or merge: the GA merges.
- [ ] **Canary on the Pro, after install per the recipe:**
  - the CLI starts with no human prompt;
  - a real small task completes through Flynn;
  - `node`, `pip` and `curl` are refused on screen;
  - Daintree's state and handback read correctly;
  - RSS and CPU are recorded against a Claude-Qwen worker;
  - the pane is closed and its exit verified.
- [ ] `EVIDENCE.md` lists every claim with its source (file:line at a pinned SHA, a run id, or a screen) and marks anything unproven as held.
