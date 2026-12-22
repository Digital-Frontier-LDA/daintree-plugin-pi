// Pi worker guard policy: plain ES module, no dependencies.
//
// Refuses EXECUTING an interpreter, a test runner, heavy, a network fetch
// (curl, wget) or a *-tests.sh / *_test.sh / *.py script. READING is allowed:
// only words in command position are judged. Two passes, and a command must
// clear both:
//
//  1. hookRefusedWord: the exact port of the fleet hook
//     ~/.daintree/ga-shared/policy/no-interpreter-hook.sh (1da32ec5). It is the
//     floor: the guard is never looser than the hook.
//  2. scanScript + judgeWords: reads the command the way the shell does (quotes,
//     substitutions, redirections, here-documents, reserved words, wrapper
//     options) to find the real command word, which pass 1 often misses
//     (GA ruling D-20261222-221).
//
// Fail-closed: input that is not a string or cannot be parsed is refused, and
// any thrown error becomes a refusal. README.md lists what this can't catch.

export const ALLOWED_TOOLS = ["read", "edit", "write", "grep", "find", "ls"];

// First-word refusal list: the hook's bad_first() cases plus the guard's
// curl/wget addition. python[0-9]* and pip[0-9]* are glob shapes: the base
// word, a digit, then anything.
const BAD_EXACT = new Set([
  "python", "pytest", "py.test", "pip", "uv", "uvx",
  "heavy", "heavy-pool", "shellcheck", "unittest",
  "node", "ruby", "perl", "deno", "bun",
  "curl", "wget",
]);

function badFirst(base) {
  return BAD_EXACT.has(base) || /^(python|pip)[0-9]/.test(base) || /(-tests\.sh|_test\.sh|\.py)$/.test(base);
}

const basename = (word) => word.slice(word.lastIndexOf("/") + 1);

class Refusal extends Error {}
const refuse = (why) => { throw new Refusal(why); };

// ---------------------------------------------------------------------------
// Pass 1: the fleet hook, ported as it is (gaps included). Don't improve it
// here; new rules go in pass 2.

const HOOK_WRAPPERS = new Set([
  "bash", "sh", "zsh", "dash", "ksh", "env", "exec", "xargs", "nohup",
  "time", "command", "builtin", "source", ".", "sudo", "nice", "timeout",
]);

// Returns the word the hook would refuse, or undefined.
function hookRefusedWord(command) {
  const flat = command
    .replace(/["'\x60]/g, " ")
    .replace(/\$\(/g, "\n")
    .replace(/&&|\|\||[;|(){}&]/g, "\n");

  for (const seg of flat.split("\n")) {
    const words = seg.split(/[ \t]+/).filter((w) => w.length > 0);
    let i = 0;
    let synonly = false;
    while (i < words.length) {
      if (/^[A-Za-z_][^=]*=/.test(words[i])) { i += 1; continue; }
      if (!HOOK_WRAPPERS.has(words[i])) break;
      i += 1;
      while (i < words.length && /^[-0-9]/.test(words[i])) {
        if (/^-(n|nx|xn)$/.test(words[i])) synonly = true;
        i += 1;
      }
    }
    if (i < words.length && !synonly && badFirst(basename(words[i]))) return words[i];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Pass 2, scanner: splits shell text into simple commands and hands each one's
// words to judgeWords. Substitutions are scanned as commands wherever they are.
//
// A word is { text, quoted, odd, glob, assign, escapes }:
//   text     the word with its quotes removed; expansions are kept as written
//   quoted   some part was quoted or escaped (so it is no reserved word)
//   odd      has an expansion or a backslash outside quotes
//   glob     has an unquoted * ? [ or {
//   assign   NAME=value
//   escapes  has $'...' escapes, which are not decoded here

const newWord = () => ({ text: "", quoted: false, odd: false, glob: false, assign: false, escapes: false });

const BACKTICK = "\x60";
const MAX_DEPTH = 12;
const REDIRECTION = /<<<|<<-?|<>|<&|<|&>>|&>|>>|>&|>\||>/y;
// The only here-document delimiters accepted, matched on the raw source right after
// "<<" or "<<-": a bare word of these characters, the same wholly inside one pair of
// quotes, or a backslash before it. The word must end there ("EOF<(x)" is one word).
const HEREDOC_DELIMITER = /[ \t]*(?:[A-Za-z0-9_.-]+|'[A-Za-z0-9_.-]+'|"[A-Za-z0-9_.-]+"|\\[A-Za-z0-9_.-]+)(?=[ \t\n;&|)]|[<>](?!\()|$)/y;

const ASSIGN_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\[[^]*\])?\+?$/;

// Scans a separate piece of shell text (a -c string, a backtick body...).
// The shell drops a backslash-newline before it reads the next character, so one right
// after "$", "<" or ">" can build an operator or an expansion that the scanner doesn't
// see. It is refused in the raw text, whatever quotes or here-document it is in.
function scanText(text, depth) {
  if (/[$<>]\\\n/.test(text)) refuse("a line continuation right after '$', '<' or '>' can't be judged");
  scanScript(text, 0, null, { heredocs: [], depth }, false);
}

// Scans from i to the closing character (")" or null for the end of the text)
// and returns the index after it. With data = true (arithmetic, array values)
// the words are not commands; substitutions inside them still are.
function scanScript(s, start, close, ctx, data) {
  ctx.depth += 1;
  if (ctx.depth > MAX_DEPTH) refuse("the command is nested too deeply to judge");

  let i = start;
  let words = [];
  let word = null;
  let redirect = null;      // set while the next word is a redirection's target
  let caseDepth = 0;
  let inPattern = false;    // between "case x in" or ";;" and the pattern's ")"

  const current = () => (word ??= newWord());
  const endWord = () => {
    if (!word) return;
    if (redirect?.heredoc) {
      ctx.heredocs.push({ end: word.text, stripTabs: redirect.stripTabs, literal: word.quoted });
    } else if (!redirect) words.push(word);
    redirect = null;
    word = null;
  };
  const endCommand = () => {
    endWord();
    redirect = null;
    const done = words;
    words = [];
    if (data) return;
    const keyword = caseKeyword(done);
    if (keyword === "case") { caseDepth += 1; inPattern = true; }
    else if (keyword === "esac") { caseDepth = Math.max(0, caseDepth - 1); inPattern = false; }
    else if (!inPattern) judgeWords(done, ctx.depth);
  };

  while (i < s.length) {
    const c = s[i];
    const next = s[i + 1];

    if (c === " " || c === "\t") { endWord(); i += 1; continue; }
    if (c === "\n") { endCommand(); i = skipHeredocs(s, i + 1, ctx); continue; }
    if (c === "#" && !word) { while (i < s.length && s[i] !== "\n") i += 1; continue; }

    // Quotes, escapes, expansions.
    if (c === "\\") {
      if (next !== "\n") {
        const w = current();
        w.quoted = true;
        w.odd = true;
        w.text += next ?? "";
      }
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) refuse("unterminated quote");
      const w = current();
      w.quoted = true;
      w.text += s.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      const w = current();
      w.quoted = true;
      i = scanQuoted(s, i + 1, '"', w, ctx);
      continue;
    }
    if (c === "$" && next === "'") {
      let end = i + 2;
      while (end < s.length && s[end] !== "'") end += s[end] === "\\" ? 2 : 1;
      if (end >= s.length) refuse("unterminated quote");
      const w = current();
      const body = s.slice(i + 2, end);
      w.quoted = true;
      w.odd = true;
      if (body.includes("\\")) w.escapes = true;
      w.text += body;
      i = end + 1;
      continue;
    }
    if (c === "$" || c === BACKTICK) {
      const w = current();
      w.odd = true;
      const end = scanExpansion(s, i, w, ctx, false);
      if (end) i = end;
      else {
        w.text += c;
        i += 1;
      }
      continue;
    }

    // Process substitution and redirections.
    if ((c === "<" || c === ">") && next === "(") {
      const w = current();
      w.odd = true;
      const end = scanScript(s, i + 2, ")", ctx, false);
      w.text += s.slice(i, end);
      i = end;
      continue;
    }
    REDIRECTION.lastIndex = i;
    const op = REDIRECTION.exec(s)?.[0];
    if (op) {
      // A number or {name} glued to the operator is a file descriptor.
      if (word && !word.quoted && /^([0-9]+|\{[A-Za-z0-9_]+\})$/.test(word.text)) word = null;
      else endWord();
      redirect = { heredoc: !data && (op === "<<" || op === "<<-"), stripTabs: op === "<<-" };
      i += op.length;
      if (redirect.heredoc) {
        HEREDOC_DELIMITER.lastIndex = i;
        if (!HEREDOC_DELIMITER.test(s)) refuse("a here-document delimiter other than EOF, 'EOF', \"EOF\" or \\EOF can't be judged");
      }
      continue;
    }

    // Separators and parentheses.
    if (c === ";" || c === "&" || c === "|") {
      endCommand();
      i += 1;
      if (c === ";" && (s[i] === ";" || s[i] === "&" || s[i] === "|")) {  // ;; ;& ;;& ;|
        while (s[i] === ";" || s[i] === "&" || s[i] === "|") i += 1;
        if (caseDepth > 0) inPattern = true;
      }
      continue;
    }
    if (c === "(") {
      if (word?.assign && word.text.endsWith("=")) {  // NAME=(values)
        const end = scanScript(s, i + 1, ")", ctx, true);
        word.text += s.slice(i, end);
        i = end;
      } else if (data) {
        endWord();
        i = scanScript(s, i + 1, ")", ctx, true);
      } else {
        endCommand();
        i = inPattern ? i + 1 : scanParen(s, i, ctx);  // "(pattern)" or a subshell
      }
      continue;
    }
    if (c === ")") {
      endCommand();
      i += 1;
      if (inPattern) { inPattern = false; continue; }
      if (close === ")") { ctx.depth -= 1; return i; }
      continue;
    }

    const w = current();
    if (c === "*" || c === "?" || c === "[" || c === "{") w.glob = true;
    if (c === "=" && !w.quoted && ASSIGN_NAME.test(w.text)) w.assign = true;
    w.text += c;
    i += 1;
  }

  endCommand();
  if (close) refuse("unterminated substitution or subshell");
  if (ctx.heredocs.length > 0) refuse("unterminated here-document");
  ctx.depth -= 1;
  return i;
}

// s[i] is "(". Arithmetic only if it closes with an adjacent "))"; otherwise
// the shell runs it as commands, so it is scanned again as commands.
function scanParen(s, i, ctx) {
  if (s[i + 1] === "(") {
    const pending = ctx.heredocs.length;
    const end = scanScript(s, i + 2, ")", ctx, true);
    if (s[end] === ")") return end + 1;
    ctx.heredocs.length = pending;
  }
  return scanScript(s, i + 1, ")", ctx, false);
}

// Text where only backslash, "$" and backticks are special: a double-quoted
// string, a parameter expansion's body (end "}") or a here-document (end null).
// Single quotes are plain text here; scanExpansion refuses any inside ${...}.
function scanQuoted(s, start, end, word, ctx) {
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === end) return i + 1;
    if (c === "\\" && i + 1 < s.length) {
      const next = s[i + 1];
      if (next !== "\n") word.text += "$\"\\\x60".includes(next) ? next : c + next;
      i += 2;
      continue;
    }
    if (end === "}" && c === '"') { i = scanQuoted(s, i + 1, '"', word, ctx); continue; }
    const after = scanExpansion(s, i, word, ctx, end === '"');
    if (after) { i = after; continue; }
    word.text += c;
    i += 1;
  }
  if (end) refuse("unterminated quote or expansion");
  return i;
}

// Scans the substitution or parameter expansion at i, keeps its source text in
// the word and returns the index after it; returns 0 if there is none at i.
function scanExpansion(s, i, word, ctx, inDoubleQuotes) {
  let end = 0;
  if (s[i] === BACKTICK) {
    const escapable = inDoubleQuotes ? "$\\\x60\"" : "$\\\x60";
    let body = "";
    end = i + 1;
    while (end < s.length && s[end] !== BACKTICK) {
      if (s[end] === "\\" && end + 1 < s.length && escapable.includes(s[end + 1])) end += 1;
      body += s[end];
      end += 1;
    }
    if (end >= s.length) refuse("unterminated backtick");
    end += 1;
    scanText(body, ctx.depth);
  } else if (s[i] === "$" && s[i + 1] === "(") {
    end = scanParen(s, i + 1, ctx);
  } else if (s[i] === "$" && s[i + 1] === "{") {
    if (/[\s|]/.test(s[i + 2] ?? "")) refuse("a brace command substitution can't be judged");
    end = scanQuoted(s, i + 2, "}", newWord(), ctx);
    // Whether a single quote quotes here depends on the operator and the quotes around it, and
    // one that does can hide the real "}". The scan is right up to the first one, so that one is
    // always in this slice, however deeply nested or escaped it is.
    if (s.slice(i + 2, end).includes("'")) refuse("a single quote inside ${...} can't be judged");
  } else {
    return 0;
  }
  word.text += s.slice(i, end);
  return end;
}

// Skips the bodies of the here-documents opened on the line that just ended.
// Substitutions in an unquoted body run, so they are scanned. In an unquoted
// document a backslash-newline joins two lines before the delimiter is compared.
function skipHeredocs(s, start, ctx) {
  let i = start;
  for (const doc of ctx.heredocs.splice(0)) {
    const strip = (text) => (doc.stripTabs ? text.replace(/^\t+/, "") : text);
    const bodyStart = i;
    for (;;) {
      if (i >= s.length) refuse("unterminated here-document");
      const lineStart = i;
      const pieces = [];
      for (let continued = true; continued;) {
        const newline = s.indexOf("\n", i);
        const lineEnd = newline < 0 ? s.length : newline;
        const piece = s.slice(i, lineEnd);
        i = Math.min(lineEnd + 1, s.length);
        // An odd number of trailing backslashes: the last one escapes the newline.
        // Counted by a backward scan: /\\*$/ is quadratic on a long run of backslashes.
        let backslashes = 0;
        while (backslashes < piece.length && piece[piece.length - 1 - backslashes] === "\\") backslashes += 1;
        continued = !doc.literal && newline >= 0 && backslashes % 2 === 1;
        pieces.push(continued ? piece.slice(0, -1) : piece);
        if (i >= s.length) break;
      }
      if (strip(pieces.join("")) === doc.end) {
        if (!doc.literal) scanQuoted(s.slice(bodyStart, lineStart), 0, null, newWord(), { heredocs: [], depth: ctx.depth });
        break;
      }
      // Shells could disagree on whether a joined line like these is the end.
      if (pieces.length > 1 && (strip(pieces[pieces.length - 1]) === doc.end || pieces.map(strip).join("") === doc.end)) {
        refuse("a line continuation makes the here-document's end unclear");
      }
    }
  }
  return i;
}

// ---------------------------------------------------------------------------
// Pass 2, judge: finds the command word of one simple command.

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const SYNTAX_CHECKERS = new Set(["bash", "sh", "zsh", "dash"]);

// Reserved words that a command can follow directly.
const PREFIX_WORDS = new Set(["if", "then", "elif", "else", "fi", "do", "done", "while", "until", "!", "{", "}"]);

// Reserved words that start a compound command ("(" and "((" end the words).
const COMPOUND_WORDS = new Set(["if", "while", "until", "for", "select", "case", "{", "[["]);

// Options that take a value in the next word when none is attached. "attached"
// lists short options whose optional value is always attached; "flags" lists
// long options without a value, to tell --login from --login-class.
const WRAPPERS = new Map([
  ["env", { short: "uCPa", long: ["unset", "chdir", "argv0"], split: true, assignments: true }],
  ["sudo", {
    short: "aCcDghpRrTtUu", assignments: true, shellFlags: "si",
    long: ["user", "group", "prompt", "close-from", "chdir", "host", "chroot", "role", "type", "command-timeout", "other-user", "login-class", "auth-type"],
    flags: ["askpass", "background", "bell", "edit", "help", "list", "login", "no-update", "non-interactive", "preserve-env", "preserve-groups", "remove-timestamp", "reset-timestamp", "set-home", "shell", "stdin", "validate", "version"],
  }],
  ["timeout", { short: "sk", long: ["signal", "kill-after"], operands: 1 }],
  ["nice", { short: "n", long: ["adjustment"] }],
  ["xargs", {
    short: "InPLsEdaJRS", attached: "iel",
    long: ["max-args", "max-procs", "max-chars", "delimiter", "arg-file"],
  }],
  ["time", { short: "fo", long: ["format", "output"] }],
  ["exec", { short: "a" }],
  ["nohup", {}],
  ["command", {}],
  ["builtin", {}],
]);

// The word's text if the shell can read it as a reserved word.
const reserved = (word) => (word && !word.quoted && !word.odd ? word.text : undefined);

// Returns the index of the first word from start on that no reserved word accounts
// for (words.length for a "for" or "select" header, which runs nothing).
function skipReserved(words, start) {
  let i = start;
  while (i < words.length) {
    const keyword = reserved(words[i]);
    if (PREFIX_WORDS.has(keyword)) i += 1;
    else if (keyword === "for" || keyword === "select") {
      if (reserved(words[i + 2]) !== "do") return words.length;
      i += 3;
    } else if (keyword === "function") i += 2;
    else if (keyword === "coproc") {
      i += 1;
      const compound = reserved(words[i + 1]);
      if (COMPOUND_WORDS.has(reserved(words[i])) || !COMPOUND_WORDS.has(compound)) continue;
      // "coproc NAME compound". zsh has no NAME and would run it as a command.
      commandName(words[i]);
      if (compound === "case") refuse("a named coprocess running 'case' can't be judged");
      i += 1;
    } else break;
  }
  return i;
}

// "case" or "esac" if the command starts with it, after other reserved words.
function caseKeyword(words) {
  let i = skipReserved(words, 0);
  while (reserved(words[i]) === "time") i = skipReserved(words, i + 1);
  const text = reserved(words[i]);
  return text === "case" || text === "esac" ? text : undefined;
}

// Refuses a denied command word, or one whose value isn't known before it runs.
// Returns its lowercased basename (macOS volumes ignore case).
function commandName(word) {
  const base = basename(word.text).toLowerCase();
  if (badFirst(base)) {
    refuse("'" + word.text + "' would EXECUTE an interpreter, test runner, heavy or a network fetch on this Mac");
  }
  if (word.odd || /[$\\\x60]/.test(word.text)) refuse("the command word '" + word.text + "' has an expansion or a backslash");
  if (word.glob && word.text !== "[" && word.text !== "[[") refuse("the command word '" + word.text + "' has a glob or a brace");
  return base;
}

// Judges a word that a command will run as shell text.
function judgeScriptWord(word, depth) {
  if (word.escapes) refuse("shell text with $'...' escapes can't be judged");
  scanText(word.text, depth);
}

// Splits an env -S string into words by env's rules, which are not the shell's:
// only blanks and quotes are special here, and what else env gives a meaning
// (backslash escapes, ${NAME}, a # comment, other white space) is refused.
function splitEnvString(option, text) {
  if (option.escapes || option.glob || /[\\$\x60]|[^\S \t]/.test(text)) {
    refuse("an env -S string with an escape, an expansion or a line break can't be judged");
  }
  const token = /(?:"[^"]*"|'[^']*'|[^ \t"'])+/g;
  if (/["']/.test(text.replace(token, ""))) refuse("unterminated quote");
  return (text.match(token) ?? []).map((raw) => {
    if (raw.startsWith("#")) refuse("an env -S string with a comment can't be judged");
    return { ...newWord(), quoted: true, text: raw.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b) };
  });
}

function judgeWords(words, depth) {
  let i = 0;
  for (;;) {
    // Reserved words and assignments before the command word.
    i = skipReserved(words, i);
    while (words[i]?.assign) i = skipReserved(words, i + 1);
    if (i >= words.length || ["case", "esac"].includes(reserved(words[i]))) return;

    const name = commandName(words[i]);
    i += 1;
    if (SHELLS.has(name)) return judgeShell(words, i, name, depth);
    if (name === "source" || name === ".") {
      if (i < words.length) judgeScriptFile(words[i]);
      return;
    }
    if (name === "eval") {
      if (words.slice(i).some((w) => w.escapes)) refuse("shell text with $'...' escapes can't be judged");
      return scanText(words.slice(i).map((w) => w.text).join(" ").replace(/^-- /, ""), depth);
    }
    if (name === "trap") {
      if (words[i]?.text === "--") i += 1;
      if (i < words.length && !words[i].text.startsWith("-")) judgeScriptWord(words[i], depth);
      return;
    }
    if (name === "find") return judgeFind(words, i, depth);

    const spec = WRAPPERS.get(name);
    if (!spec) return;
    i = skipWrapperOptions(words, i, spec);
  }
}

// Returns the index of the first word after a wrapper's options and operands.
// An env -S string is replaced in words by the words env splits it into, since
// the words after it belong to the same command.
function skipWrapperOptions(words, start, spec) {
  let i = start;
  let startsShell = false;
  while (i < words.length) {
    const text = words[i].text;
    if (text === "--") { i += 1; break; }
    if (text === "-" && spec.assignments) { i += 1; continue; }  // "env -" is "env -i"
    if (!text.startsWith("-") || text === "-") break;
    const option = words[i];
    i += 1;

    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const name = text.slice(2, eq < 0 ? undefined : eq);
      const names = (long) => long.startsWith(name);  // GNU accepts abbreviations
      if (spec.split && names("split-string")) {
        if (eq >= 0) words.splice(i, 0, ...splitEnvString(option, text.slice(eq + 1)));
        else if (i < words.length) words.splice(i, 1, ...splitEnvString(words[i], words[i].text));
      } else if (eq < 0 && spec.long?.some(names) && !spec.flags?.includes(name)) {
        if (!spec.long.includes(name) && spec.flags?.some(names)) refuse("the option '" + text + "' is ambiguous");
        i += 1;
      }
      if (spec.shellFlags && (name === "shell" || name === "login")) startsShell = true;
      continue;
    }

    for (let k = 1; k < text.length; k += 1) {
      const rest = text.slice(k + 1);
      if (spec.split && text[k] === "S") {
        if (rest) words.splice(i, 0, ...splitEnvString(option, rest));
        else if (i < words.length) words.splice(i, 1, ...splitEnvString(words[i], words[i].text));
        break;
      }
      if (spec.short?.includes(text[k])) {
        if (!rest) i += 1;
        break;
      }
      if (spec.attached?.includes(text[k])) break;
      if (spec.shellFlags?.includes(text[k])) startsShell = true;
    }
  }
  i += spec.operands ?? 0;
  if (spec.assignments) while (i < words.length && /^[^=]+=/.test(words[i].text)) i += 1;
  if (startsShell && i >= words.length) refuse("a shell with no script argument runs whatever it is fed");
  return i;
}

function judgeShell(words, start, name, depth) {
  let i = start;
  let onlySyntax = false;   // every option so far is -n, -nx or -xn
  let hasScriptText = false;
  let readsStdin = false;
  if (/^--(version|help)$/.test(words[i]?.text ?? "")) return;
  while (i < words.length) {
    const text = words[i].text;
    if (text === "--" || (text === "-" && i + 1 < words.length)) { i += 1; break; }
    if (text === "-" || !/^[-+]/.test(text)) break;
    onlySyntax = (onlySyntax || i === start) && /^-(n|nx|xn)$/.test(text);
    i += 1;
    if (text.startsWith("--")) {
      if (text === "--rcfile" || text === "--init-file") i += 1;
      continue;
    }
    for (const flag of text.slice(1)) {
      if (flag === "o" || flag === "O") i += 1;   // the option's name is the next word
      if (flag === "c" && text[0] === "-") hasScriptText = true;
      if (flag === "s") readsStdin = true;
    }
  }
  if (onlySyntax && SYNTAX_CHECKERS.has(name)) return;  // "bash -n f" only parses f
  if (readsStdin || i >= words.length) refuse("a shell with no script argument runs whatever it is fed");
  if (hasScriptText) return judgeScriptWord(words[i], depth);
  judgeScriptFile(words[i]);
}

// Removes repeated slashes and "." components, and resolves ".." by its text.
function normalisePath(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== ".." || (parts.length > 0 && parts[parts.length - 1] !== "..")) {
      if (part === "..") parts.pop();
      else parts.push(part);
    } else if (!path.startsWith("/")) parts.push(part);
  }
  return (path.startsWith("/") ? "/" : "") + parts.join("/");
}

// Anything under /dev or /proc, and the names a stream has in them (the shell
// may have changed directory). Lowercased: macOS volumes ignore case.
const STREAM_PATH = /^\/(dev|proc)\/|(^|\/)(stdin|dev\/tty[^/]*|fd\/[0-9]+)$|^[0-9]+$/;

function judgeScriptFile(word) {
  if (/^(-$|<\()/.test(word.text) || STREAM_PATH.test(normalisePath(word.text.toLowerCase()))) refuse("a shell reading its script from a stream can't be judged");
  commandName(word);
}

function judgeFind(words, start, depth) {
  for (let i = start; i < words.length; i += 1) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(words[i].text)) continue;
    let end = i + 1;
    while (end < words.length && words[end].text !== ";" && !(words[end].text === "+" && words[end - 1].text === "{}")) end += 1;
    judgeWords(words.slice(i + 1, end), depth);
    i = end;
  }
}

// ---------------------------------------------------------------------------

export function judgeBash(command) {
  if (typeof command !== "string") return { allow: false, reason: "bad input" };
  try {
    if (command.includes("\0")) refuse("the command has a NUL character");
    const word = hookRefusedWord(command);
    if (word !== undefined) {
      refuse("'" + word + "' would EXECUTE an interpreter, test runner, heavy or a network fetch on this Mac");
    }
    scanText(command, 0);
    return { allow: true };
  } catch (e) {
    // Fail closed: a Refusal, and any other error, refuses the command.
    const why = e instanceof Refusal ? e.message : "error, fail-closed: " + String(e);
    return {
      allow: false,
      reason: "REFUSED by the Pi worker guard: " + why +
        ". Workers do static checks only; the PA runs suites on heavy.",
    };
  }
}

export function judgeToolCall(toolName, input) {
  try {
    if (toolName === "bash") return judgeBash(input?.command);
    if (ALLOWED_TOOLS.includes(toolName)) return { allow: true };
    return { allow: false, reason: `tool not allowed for workers: ${toolName}` };
  } catch (e) {
    // Fail closed: any thrown error becomes a refusal.
    return {
      allow: false,
      reason: `REFUSED by the Pi worker guard (error; fail-closed): ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
