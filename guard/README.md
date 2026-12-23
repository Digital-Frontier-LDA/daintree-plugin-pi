# Pi worker guard

A Pi extension that makes a Pi worker refuse, fail-closed, every command the fleet's
Claude Code worker hook refuses, plus the forms that hook misses (GA ruling D-20261222-221).
The floor is an exact port of `~/.daintree/ga-shared/policy/no-interpreter-hook.sh`
(sha256 `1da32ec5…`), which also covers the 10 deny rules of `qwen-worker-settings.json`
(`90c70ea4…`: python, python3, pytest, uv run, uv, pip, pip3, heavy, heavy-pool, shellcheck).
A second pass accepts only a small subset of bash, parsed completely except for two
[known gaps](#known-gaps-in-the-parser), and refuses the rest with a hint on how to rewrite the command (GA ruling D-20261223-004).

**This guard catches mistakes. It is not a security boundary.** The boundary is the sandbox the
worker runs in and the credentials it doesn't have. See [Still can't catch](#still-cant-catch).

| File | Role |
|---|---|
| `policy.mjs` | The rules, as plain JavaScript: `judgeBash(command)`, `judgeToolCall(toolName, input)`. |
| `pi-worker-guard.ts` | The Pi extension: on `tool_call`, blocks whatever `policy.mjs` refuses. |
| `cases.tsv` | The cases: the hook selftest's 28 (`hook`), cases where both agree (`both`), and commands only the guard refuses (`guard`). |
| `parity.sh` | Runs the real fleet hook on `cases.tsv` (bash + jq): it must agree on `hook` and `both` rows and allow every `guard` row. |
| `../test/worker-guard.test.mjs` | Runs `policy.mjs` on every case, and the extension's handler on a stub `pi` (`npm run test:guard`, on heavy; needs Node 22.18+ or 23.6+ to import the `.ts` file). |

## Launch

```
pi -ne -e <checkout>/guard/pi-worker-guard.ts --no-mcp --provider flynn --model qwen3.8-27b-thinking --thinking high
```

- `-ne` stops Pi loading any other extension; `-e` loads only this guard.
- A missing guard file makes Pi exit 1 before the session starts, so a worker never runs unguarded.
- Proof: `pi -ne -e <missing>.ts …` printed `Failed to load extension … Extension path does not exist` and exited 1.
  A file that exists but fails to load should do the same; that has not been tried.

## What it refuses

- **bash:** a denied command word anywhere in the command, compared by lowercased basename.
  - Refused: `python*`, `pytest`, `py.test`, `pip*`, `uv`, `uvx`, `heavy`, `heavy-pool`, `shellcheck`, `unittest`, `node`, `ruby`, `perl`, `deno`, `bun`, `*-tests.sh`, `*_test.sh`, `*.py`.
  - **Beyond the hook:** `curl` and `wget`, always. No host allowlist exists yet; adding one needs a GA decision.
  - The command word is found in every command of the text: after separators, inside `$(…)`, loops, `if`, functions and here-document bodies, after assignments (`FOO="a b"`) and redirections (`2>/dev/null`), and after the wrappers `bash sh zsh dash ksh env exec xargs nohup time command builtin source . sudo nice timeout`, by name or by path, with their options' values.
  - The text given to `sh -c`, `env -S` (split by env's rules, with the words after it), `eval` and `trap`, and the target of `find -exec` / `-execdir` / `-ok` / `-okdir`, are judged as commands too.
  - Also refused, because what would run can't be known: a command word with an expansion, a backslash or a glob (`$n -v`, `\python3`, `{}`), a shell with no script argument (`… | sh`, `bash < f`, `bash <<EOF`) or with a stream as its script (`/dev/./fd/0`, anything under `/dev` or `/proc`), an `env -S` string with a backslash, a `$` or a line break, and an ambiguous `sudo` option (`--log`).
  - Allowed: a syntax check, `-n` / `-nx` / `-xn` as the only options of `bash`, `sh`, `dash` or `zsh`. After any other wrapper `-n` is that wrapper's own option, so `xargs -n 1 python3` is refused. Reading files that mention the denied words is allowed.
  - Some harmless commands are refused too: `"$HOME/bin/tool"` and `bash "$f"` (write the path out), and `grep "a; node b"` (the hook splits inside quotes).
- **bash outside the accepted grammar**, whatever it would run: see the next section.
- **Other tools:** only `read`, `edit`, `write`, `grep`, `find`, `ls` are allowed; any other tool (MCP, codemode, extension tools) is refused.
- Any error while judging refuses the call.

## The accepted grammar

Anything outside this list is refused. What is on it is parsed completely, with two exceptions that can let a
denied command through: continuations in an unquoted here-document body, and brace expansions in arguments. See
[Known gaps in the parser](#known-gaps-in-the-parser).

- **Lists:** commands joined by a line break, `;`, `&&`, `||` or `|`; `! command`; `#` comments.
- **Commands:** assignments, words and redirections; `{ …; }`; `( … )`; `if` / `elif` / `else`; `while`; `until`; `for NAME in words; do …; done`; `NAME() { …; }`; `[[ words ]]` on one line, without `&&`, `||`, `<`, `>` or parentheses.
- **Words:** plain characters, `\x`, `'…'`, `"…"`, `$NAME`, `$1`, `$?` and the like, `$(…)` around commands of this same grammar, and `$((…))` around names, numbers and operators only.
- **`${…}`:** `${NAME}`, `${#NAME}`, `${!NAME}`, `${NAME[0]}`, or a name with `:-` `-` `:=` `=` `:+` `+` `:?` `?` `#` `##` `%` `%%` `/` `//` `^` `,` or `:offset:length` and a plain value. No quotes, parentheses, `<`, `>` or line breaks inside, and a backslash only before one of `/ . * ? [ ] # %`. A single quote is refused even within a `$(…)` nested in the `${…}`.
- **Redirections:** `<`, `>`, `>>`, with a number before them or not, `2>&1`, `>&2`, `&>`, and `<<WORD` or `<<-WORD`.
- **Here-documents:** `WORD` is `EOF`, `'EOF'`, `"EOF"` or `\EOF` (a letter or `_`, then `A-Z a-z 0-9 _ . -`). One at a time, with the rest of its command on the same line. Inside `$(…)` the closing `)` goes on the line after the end word, and the text can't have an unmatched `)`.
- **A backslash at the end of a line** only after a space or tab, or at the start of a line. Single-quoted text and here-document bodies are exempt from this refusal, except right after a `$` in an unquoted body or where the join could make the end word. For a quoted end word that is right: bash keeps the body as it is. For an unquoted one it is a gap: bash joins those lines before it reads the body, and the guard parses them unjoined (gap 1 [below](#known-gaps-in-the-parser)).

| Refused | Write instead |
|---|---|
| `foo\` + line break | the command on one line, or a space before the `\` |
| backticks | `$(…)`; single quotes, or a quoted end word (`<<'EOF'`), if the backtick is text |
| `$[…]`, `((…))`, `$((…))` with parentheses, `<` or `>` | `x=$((x+1))` in small steps, `[ "$a" -lt "$b" ]` |
| `"${x#"$y"}"`, `${x:-'a b'}`, `${x@P}`, `${ cmd; }` | put the value in a variable first, or use `$(…)` |
| `$'…'`, `$"…"` | plain quotes, or `printf` |
| `case`, `select`, `for ((…))`, `for x do`, `function f`, `coproc` | `if` / `elif`, `for x in …`, `f() { …; }`, or a script file |
| arrays: `A=(…)`, `a[1]=x` | plain variables, a `for` loop over words, or a script file |
| `<(…)`, `>(…)` | an intermediate file, or a pipe |
| `cmd &` | the command in the foreground |
| `<<<`, `&>>`, `>\|`, `\|&`, `<>`, `{fd}>` | `printf … \|`, `>> f 2>&1`, `>`, `2>&1 \|`, a plain `<` or `>` |
| two here-documents at once, or one inside a here-document | one command per file |
| `[[ a && b ]]`, `[[ $x =~ (a\|b) ]]` | `[ a ] && [ b ]`, or `grep -E` |

A script file is judged only by its name when it is run, so prefer the rewrite when there is one.

## Still can't catch

The sandbox and the missing credentials have to stop these; this guard doesn't.

The guard judges the text of a command, not what the machine ends up running. These still get through:

- **Computed text:** `eval "echo $x"` or `sh -c "echo $x"` where `$x` holds more commands. Only a command word that is itself an expansion is refused.
- **Aliases and functions** whose definition was not visible as a denied command, such as `alias n=node` followed by `n`, or ones from the shell's startup files.
- **Scripts:** one written with `write` and run with `sh script.sh` or `./script`, whatever it contains or its `#!` line names. Only the script's name is judged.
- **Encoded payloads** decoded to a file that is then run. (Piping into a bare shell is refused.)
- **Renamed interpreters:** a symlink or copy under another name.
- **Programs that aren't on the list:** `npm`, `npx`, `make`, `go`, `php`, `osascript` and others, which are or start interpreters.
- **Programs that run other commands but aren't on the wrapper list:** `awk 'BEGIN{system("…")}'`, `git -c alias.x='!…'`, git hooks and pagers, `ssh host …`, `parallel`, `fd -x`, `watch`, `setsid`, `stdbuf`, `doas`, `caffeinate`.
- **Environment tricks:** `BASH_ENV=file bash x.sh`, a changed `PATH`.
- **Other network access:** `git`, `gh`, `ssh`, `nc`, bash's `/dev/tcp`.
- **Shell-specific syntax:** the parser follows bash. Syntax that only zsh or ksh has, inside `zsh -c` or `ksh -c`, may be misread, and so may a here-document with an odd quote inside `$(…)` by the old bash 3.2 of macOS.
- **Changes to the guard itself:** `write` and `edit` have no path limit, so a worker can edit this checkout and affect the next session.
- **Pi's own `!command`**, typed by a person in the editor (`user_bash`).

### Known gaps in the parser

Accepted for this version by GA ruling D-20261223-004 (option B) and tracked in bead `daintree-plugin-pi-lvn`. They were
found by reading the code, not by running the examples. Gaps 1 and 2 let a denied command through; 3 and 4 don't.

1. **A continuation in an unquoted here-document body.** Bash removes every backslash + line break from the body first;
   the guard parses the body without doing so. A comment inside `$(…)` that ends in a backslash can therefore hide a command.
   This is allowed, and bash runs `node -v`:

   ```
   cat <<EOF
   $(ls #\
   echo '
   no"de" -v
   #'
   )
   EOF
   ```

   Planned fix: join the continuations in an unquoted body before parsing it, or refuse a comment that ends in a backslash there.
2. **A brace expansion in arguments.** The guard reads it as one word; bash makes several words of it.
   `timeout {5,node} -v` is allowed and runs `node -v`; so do `find . -maxdepth 0 {-exec,node,-v,\;}` and `env -u {A,node} -v`.
   Planned fix: refuse an unquoted `{` with `,` or `..` in the arguments of a wrapper, a shell or `find`.
3. **A slow check of `$((…))`.** The pattern that checks arithmetic can take exponential time, so a long expression it doesn't accept
   can hang Pi instead of being refused. Example: `$((` with about eight long `$names` joined by `+`, then a `(`.
   Planned fix: add `(?![A-Za-z0-9_])` after the `$NAME` part of the pattern.
4. **A wrong hint.** `while read -r x; do echo "$x"; done < <(ls)` is refused, as it should be, but as "a redirection has no file"
   instead of with the hint for `<(…)`. Planned fix: give the process-substitution hint there.

Closing the gaps in the first list needs an OS-level sandbox. The fleet hook still has every gap that the `guard` rows of `cases.tsv` show.
