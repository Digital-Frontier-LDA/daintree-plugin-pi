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
//  2. Parser + judgeWords: parses a small subset of bash completely, refuses
//     anything outside it with a rewrite hint, and judges the real command word
//     of every command, which pass 1 often misses (GA rulings D-20261222-221
//     and D-20261223-004).
//
// Fail-closed: input that is not a string or cannot be parsed is refused, and
// any thrown error becomes a refusal. This catches mistakes; it is not a
// security boundary. README.md lists what it can't catch.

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
// Pass 2, parser: accepts a small subset of bash that it parses completely, and
// refuses everything else with a hint on how to rewrite the command
// (GA ruling D-20261223-004). When a form is missing here, the answer is a
// refusal, never a guess: don't add a form unless it is parsed in full.
//
//   script    lists of pipelines joined by ; newline && || |, with # comments
//   command   assignments, words and redirections; { }, ( ), if, while, until,
//             "for NAME in words", "NAME() { ...; }", and [[ words ]]
//   word      plain characters, \x, '...', "...", $NAME, ${NAME}, ${NAME:-word}
//             and the like, $(script), $((plain arithmetic))
//   redirect  < > >> &> N>&M, and one <<WORD or <<-WORD per line
//
// Each simple command's words go to judgeWords. A word is
// { text, quoted, odd, glob, assign }:
//   text     the word with its quotes removed; expansions are kept as written
//   quoted   some part was quoted or escaped (so it is no reserved word)
//   odd      has an expansion or a backslash outside quotes
//   glob     has an unquoted * ? [ or {
//   assign   NAME=value or NAME+=value

const newWord = () => ({ text: "", quoted: false, odd: false, glob: false, assign: false });

const BACKTICK = "\x60";
const MAX_DEPTH = 12;

const RESERVED = /(?:if|then|elif|else|fi|do|done|while|until|for|case|esac|select|function|coproc|\[\[|\{|\}|!(?=[ \t]))(?=[ \t\n;&|()<>]|$)/y;
const FUNCTION_HEAD = /[A-Za-z_][A-Za-z0-9_-]*[ \t]*\([ \t]*\)/y;
const FOR_HEAD = /for[ \t]+[A-Za-z_][A-Za-z0-9_]*[ \t]+in(?=[ \t\n;])/y;
const SUBSCRIPT = /[A-Za-z_][A-Za-z0-9_]*\[/y;
const REDIRECTION = /([0-9]*)(<<<|<<-|<<|<>|<&|<|>>|>&|>\||>)|()(&>>|&>)/y;
const NAMED_DESCRIPTOR = /\{[A-Za-z_][A-Za-z0-9_]*\}[<>]/y;
const DESCRIPTOR_COPY = /[0-9]+(?=[ \t\n;&|)]|$)/y;
// A here-document delimiter: a bare word of these characters, the same wholly inside one
// pair of quotes, or a backslash before it, and nothing glued to its end.
const HEREDOC_DELIMITER = /[ \t]*(?:([A-Za-z_][A-Za-z0-9_.-]*)|'([A-Za-z_][A-Za-z0-9_.-]*)'|"([A-Za-z_][A-Za-z0-9_.-]*)"|\\([A-Za-z_][A-Za-z0-9_.-]*))(?=[ \t\n;&|)<>]|$)/y;
// No parentheses, quotes, "<" or ">": the first ")" can only be the end.
const ARITHMETIC = /\$\(\((?:[A-Za-z0-9_ \t+*\/%,:?=!&|^~-]|\$[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9_])|\$\{#?[A-Za-z_][A-Za-z0-9_]*\})*\)\)/y;
const PARAMETER = /\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/y;
const BRACE_HEAD = /\$\{[#!]?(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*?$!#-])(?:\[(?:[0-9]+|[@*])\])?/y;
const BRACE_OPERATOR = /:?[-=?+]|##?|%%?|\/[\/#%]?|\^\^?|,,?|:/y;

const HINT_CONTINUATION = "a backslash at the end of a line is accepted only after a space: write the command on one line";
const HINT_BACKTICK = "backtick substitution isn't accepted: use $(...), or single quotes if the backtick is plain text";
const HINT_ARITHMETIC = "only plain $((...)) arithmetic without parentheses, quotes, '<' or '>' is accepted: compute it in smaller steps, or compare with [ a -lt b ]";
const HINT_BRACE = "only plain ${NAME}, ${NAME:-word} and similar are accepted, without quotes, backslashes, parentheses, '<' or '>' inside: put the value in a variable first";
const HINT_PROCESS = "process substitution <(...) or >(...) isn't accepted: write the output to a file first, or use a pipe";
const HINT_HEREDOC_NESTED = "only one here-document at a time is accepted, ended before its command, substitution or subshell ends: write the text to a file first, one command per file";
const HINT_COMPOUND = {
  case: "'case' isn't accepted: use if [ ... ]; then ...; elif ...; fi, or a script file",
  select: "'select' isn't accepted: use a for loop",
  function: "'function NAME' isn't accepted: write NAME() { ...; }",
  coproc: "'coproc' isn't accepted: run the command on its own, or use a pipe",
};

// Judges a separate piece of shell text (the command itself, a -c string, eval's text...).
function scanText(text, depth) {
  new Parser(text, depth).script();
}

class Parser {
  constructor(text, depth, inBody = false) {
    this.s = text;
    this.i = 0;
    this.depth = depth;
    this.inBody = inBody;       // the text is a here-document's body
    this.substitutions = 0;     // how many $(...) are open
    this.heredoc = null;        // opened on this line, its body not read yet
    this.enter();
  }

  enter() {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) refuse("the command is nested too deeply to judge: split it into separate commands");
  }

  // Matches a sticky pattern at the current position, without moving.
  match(pattern) {
    pattern.lastIndex = this.i;
    return pattern.exec(this.s);
  }

  reserved() {
    return this.match(RESERVED)?.[0];
  }

  expect(keyword) {
    this.skipBlanks();
    if (this.reserved() !== keyword) refuse("the command can't be parsed ('" + keyword + "' expected): write it more simply, one command per line");
    this.i += keyword.length;
  }

  // --- Blanks, comments, line ends

  // Skips blanks, accepted line continuations and a comment. Called only between tokens.
  skipBlanks() {
    const { s } = this;
    for (;;) {
      const c = s[this.i];
      if (c === " " || c === "\t") this.i += 1;
      else if (c === "\\" && s[this.i + 1] === "\n") {
        this.checkContinuation();
        this.i += 2;
      } else if (c === "#") {
        const start = this.i;
        while (this.i < s.length && s[this.i] !== "\n") this.i += 1;
        // Old shells look for the closing ")" inside comments too.
        if (this.substitutions > 0 && /[()'"\x60]/.test(s.slice(start, this.i))) {
          refuse("a comment with quotes or parentheses inside $(...) can't be judged: remove the comment");
        }
      } else return;
    }
  }

  // The shell drops a backslash-newline before it reads the next character, so one inside a
  // token can build an operator. After a blank or a line start there is no token to split.
  checkContinuation() {
    if (this.i > 0 && !" \t\n".includes(this.s[this.i - 1])) refuse(HINT_CONTINUATION);
  }

  skipNewlines() {
    for (;;) {
      this.skipBlanks();
      if (this.s[this.i] !== "\n") return;
      this.newline();
    }
  }

  newline() {
    const doc = this.heredoc;
    if (doc && this.s.slice(doc.from, this.i).includes("\n")) {
      refuse("a line break between a here-document's <<WORD and the end of its line can't be judged: put the whole command on that line");
    }
    this.i += 1;
    this.heredoc = null;
    if (doc) this.heredocBody(doc);
  }

  // --- Lists and pipelines

  script() {
    this.list([]);
    if (this.i < this.s.length) refuse("the command can't be parsed (unexpected '" + this.s[this.i] + "'): write it more simply, one command per line");
    if (this.heredoc) refuse("unterminated here-document: end it with its delimiter alone on a line");
  }

  // Parses commands up to the end, a ")" or one of the reserved words in stop, which is not
  // consumed. Returns how many there were.
  list(stop) {
    let count = 0;
    this.skipNewlines();
    while (this.i < this.s.length && this.s[this.i] !== ")" && !stop.includes(this.reserved())) {
      this.andOr();
      count += 1;
      this.skipBlanks();
      const c = this.s[this.i];
      if (c === ";") this.i += 1;
      else if (c === "&") refuse("a background command (&) isn't accepted: run it in the foreground");
      else if (c !== "\n") break;
      this.skipNewlines();
    }
    return count;
  }

  // A list that must have a command, then the reserved word that ends it.
  block(stop) {
    if (this.list(stop) === 0) refuse("a command is missing: write it more simply, one command per line");
  }

  andOr() {
    this.pipeline();
    for (;;) {
      this.skipBlanks();
      if (!this.s.startsWith("&&", this.i) && !this.s.startsWith("||", this.i)) return;
      this.i += 2;
      this.skipNewlines();
      this.pipeline();
    }
  }

  pipeline() {
    this.skipBlanks();
    if (this.reserved() === "!") this.i += 1;
    this.command();
    for (;;) {
      this.skipBlanks();
      if (this.s[this.i] !== "|" || this.s[this.i + 1] === "|") return;
      if (this.s[this.i + 1] === "&") refuse("'|&' isn't accepted: use 2>&1 |");
      this.i += 1;
      this.skipNewlines();
      this.command();
    }
  }

  // --- Commands

  command() {
    this.skipBlanks();
    if (this.s[this.i] === "(") {
      if (this.s[this.i + 1] === "(") refuse("'((' isn't accepted: use [ a -lt b ] or x=$((x+1)), and a space between two subshell parentheses");
      this.i += 1;
      this.enter();
      this.block([]);
      this.closeParen();
      this.depth -= 1;
      return this.redirections();
    }
    const keyword = this.reserved();
    if (keyword === undefined || keyword === "[[") {
      const head = this.match(FUNCTION_HEAD);
      if (!head) return this.simple();
      this.i += head[0].length;
      this.skipNewlines();
      if (this.reserved() !== "{") refuse("a function's body must be in braces: write NAME() { ...; }");
      return this.compound("{");
    }
    if (Object.hasOwn(HINT_COMPOUND, keyword)) refuse(HINT_COMPOUND[keyword]);
    this.compound(keyword);
  }

  compound(keyword) {
    this.enter();
    if (keyword === "for") {
      const head = this.match(FOR_HEAD);
      if (!head) refuse("only 'for NAME in words; do ...; done' is accepted: write the loop that way");
      this.i += head[0].length;
      do this.skipBlanks(); while (this.word());
      if (this.s[this.i] !== ";" && this.s[this.i] !== "\n") refuse("only 'for NAME in words; do ...; done' is accepted: write the loop that way");
      if (this.s[this.i] === ";") this.i += 1;
      this.skipNewlines();
      this.expect("do");
      this.block(["done"]);
      this.expect("done");
    } else if (keyword === "while" || keyword === "until") {
      this.i += keyword.length;
      this.block(["do"]);
      this.expect("do");
      this.block(["done"]);
      this.expect("done");
    } else if (keyword === "if") {
      this.i += 2;
      this.block(["then"]);
      this.expect("then");
      this.block(["elif", "else", "fi"]);
      while (this.reserved() === "elif") {
        this.i += 4;
        this.block(["then"]);
        this.expect("then");
        this.block(["elif", "else", "fi"]);
      }
      if (this.reserved() === "else") {
        this.i += 4;
        this.block(["fi"]);
      }
      this.expect("fi");
    } else if (keyword === "{") {
      this.i += 1;
      this.block(["}"]);
      this.expect("}");
    } else {
      refuse("the command can't be parsed (unexpected '" + keyword + "'): write it more simply, one command per line");
    }
    this.depth -= 1;
    this.redirections();
  }

  // The ")" of a subshell or a substitution.
  closeParen() {
    if (this.s[this.i] !== ")") refuse("unterminated substitution or subshell: write the command more simply");
    if (this.heredoc) refuse(HINT_HEREDOC_NESTED);
    this.i += 1;
  }

  simple() {
    const words = [];
    let redirected = false;
    for (;;) {
      this.skipBlanks();
      if (this.redirection()) { redirected = true; continue; }
      // Where an assignment can stand, bash reads NAME[...] to its "]", operators included.
      if (words.every((w) => w.assign || /^(time|-p|--)$/.test(w.text)) && this.match(SUBSCRIPT)) {
        refuse("an array element (NAME[...]) at the start of a command isn't accepted: use plain variables");
      }
      const word = this.word();
      if (!word) break;
      words.push(word);
    }
    if (this.s[this.i] === "(") refuse("a '(' after a word isn't accepted: quote it if it is text; for an array or an extended glob use plain words or a script file");
    if (words.length === 0) {
      if (!redirected) refuse("a command is missing: write it more simply, one command per line");
      return;
    }
    if (reserved(words[0]) === "[[") {
      if (redirected || words.findIndex((w) => reserved(w) === "]]") !== words.length - 1) {
        refuse("only a simple [[ ... ]] on one line is accepted, without &&, ||, <, > or parentheses: use [ ... ] && [ ... ]");
      }
      return;
    }
    judgeWords(words, this.depth);
  }

  // --- Redirections

  redirections() {
    do this.skipBlanks(); while (this.redirection());
  }

  // Parses one redirection; returns false if there is none here.
  redirection() {
    if (this.match(NAMED_DESCRIPTOR)) refuse("a {name}> redirection isn't accepted: use a plain > file");
    const found = this.match(REDIRECTION);
    if (!found) return false;
    const op = found[2] ?? found[4];
    this.i += found[0].length;
    if (this.s[this.i] === "(") refuse(HINT_PROCESS);
    if (op === "<<" || op === "<<-") {
      if (this.heredoc || this.inBody) refuse(HINT_HEREDOC_NESTED);
      const word = this.match(HEREDOC_DELIMITER);
      if (!word) refuse("a here-document delimiter other than EOF, 'EOF', \"EOF\" or \\EOF can't be judged: use a plain <<'EOF'");
      this.i += word[0].length;
      this.heredoc = {
        end: word[1] ?? word[2] ?? word[3] ?? word[4],
        literal: word[1] === undefined,
        stripTabs: op === "<<-",
        from: this.i,
      };
      return true;
    }
    if (op === ">&") {
      const copy = this.match(DESCRIPTOR_COPY);
      if (!copy) refuse("only a number is accepted after '>&', as in 2>&1: use &> file or > file 2>&1");
      this.i += copy[0].length;
      return true;
    }
    if (op === "<<<") refuse("a here-string (<<<) isn't accepted: use printf '%s\\n' \"text\" | command");
    if (op === "&>>") refuse("'&>>' isn't accepted: use >> file 2>&1");
    if (op === ">|") refuse("'>|' isn't accepted: use >");
    if (op === "<>" || op === "<&") refuse("'" + op + "' isn't accepted: use a plain < file");
    this.skipBlanks();
    if (!this.word()) refuse("a redirection has no file: write it as > file");
    return true;
  }

  // Reads a here-document's body, from the line after the one that opened it. Substitutions in
  // an unquoted body run, so they are parsed. In an unquoted document a backslash-newline joins
  // two lines before the delimiter is compared.
  heredocBody(doc) {
    const { s } = this;
    const strip = (text) => (doc.stripTabs ? text.replace(/^\t+/, "") : text);
    const bodyStart = this.i;
    for (;;) {
      if (this.i >= s.length) refuse("unterminated here-document: end it with its delimiter alone on a line");
      const lineStart = this.i;
      const pieces = [];
      for (let continued = true; continued;) {
        const newline = s.indexOf("\n", this.i);
        const lineEnd = newline < 0 ? s.length : newline;
        const piece = s.slice(this.i, lineEnd);
        this.i = Math.min(lineEnd + 1, s.length);
        // An odd number of trailing backslashes: the last one escapes the newline.
        // Counted by a backward scan: /\\*$/ is quadratic on a long run of backslashes.
        let backslashes = 0;
        while (backslashes < piece.length && piece[piece.length - 1 - backslashes] === "\\") backslashes += 1;
        continued = !doc.literal && newline >= 0 && backslashes % 2 === 1;
        pieces.push(continued ? piece.slice(0, -1) : piece);
        if (this.i >= s.length) break;
      }
      const line = strip(pieces.join(""));
      if (line === doc.end) {
        const body = s.slice(bodyStart, lineStart);
        if (this.substitutions > 0) checkParentheses(body);
        if (!doc.literal) new Parser(body, this.depth, true).body();
        return;
      }
      // Shells could disagree on whether a joined line like these is the end.
      if (pieces.length > 1 && (strip(pieces[pieces.length - 1]) === doc.end || pieces.map(strip).join("") === doc.end)) {
        refuse("a line continuation makes the here-document's end unclear: remove the backslash at the end of the line");
      }
      // Some versions of bash end the document at "EOF)" inside $(...).
      if (this.substitutions > 0 && line.startsWith(doc.end) && line.includes(")")) {
        refuse("a here-document's end inside $(...) must be alone on its line: put the ')' on the next line");
      }
    }
  }

  // The text of an unquoted here-document, where only backslash, "$" and backticks are special.
  body() {
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === "\\") this.i += 2;
      else if (c === BACKTICK) refuse("a backtick in a here-document runs a command: quote the delimiter, as in <<'EOF'");
      else if (c === "$") this.dollar(true);
      else this.i += 1;
    }
  }

  // --- Words

  // Parses the word here; returns null if there is none.
  word() {
    const { s } = this;
    const word = newWord();
    const start = this.i;
    while (this.i < s.length) {
      const c = s[this.i];
      if (" \t\n;&|()<>".includes(c)) break;
      if (c === "\\") {
        const next = s[this.i + 1];
        if (next === "\n") refuse(HINT_CONTINUATION);
        if (next === undefined) refuse("a backslash at the end of the command can't be judged: remove it");
        word.quoted = true;
        word.odd = true;
        word.text += next;
        this.i += 2;
      } else if (c === "'") {
        const end = s.indexOf("'", this.i + 1);
        if (end < 0) refuse("unterminated quote: close it, or put the text in a file");
        word.quoted = true;
        word.text += s.slice(this.i + 1, end);
        this.i = end + 1;
      } else if (c === '"') {
        word.quoted = true;
        this.doubleQuoted(word);
      } else if (c === BACKTICK) {
        refuse(HINT_BACKTICK);
      } else if (c === "$") {
        word.odd = true;
        const from = this.i;
        this.dollar(false);
        word.text += s.slice(from, this.i);
      } else {
        if (c < " " || c === "\x7f") refuse("a control character outside quotes can't be judged: remove it");
        if ("*?[{".includes(c)) word.glob = true;
        if (c === "=" && !word.quoted && /^[A-Za-z_][A-Za-z0-9_]*\+?$/.test(word.text)) word.assign = true;
        word.text += c;
        this.i += 1;
      }
    }
    return this.i > start ? word : null;
  }

  doubleQuoted(word) {
    const { s } = this;
    this.i += 1;
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === '"') {
        this.i += 1;
        return;
      }
      if (c === "\\") {
        const next = s[this.i + 1] ?? "";
        if (next === "\n") this.checkContinuation();
        else word.text += "$\"\\\x60".includes(next) ? next : c + next;
        this.i += 2;
      } else if (c === BACKTICK) {
        refuse(HINT_BACKTICK);
      } else if (c === "$") {
        const from = this.i;
        this.dollar(true);
        word.text += s.slice(from, this.i);
      } else {
        word.text += c;
        this.i += 1;
      }
    }
    refuse("unterminated quote: close it, or put the text in a file");
  }

  // Parses what starts with the "$" here. quoted: in double quotes or a here-document.
  dollar(quoted) {
    const { s } = this;
    const next = s[this.i + 1];
    if (next === "(") {
      if (s[this.i + 2] !== "(") return this.substitution();
      const arithmetic = this.match(ARITHMETIC);
      if (!arithmetic) refuse(HINT_ARITHMETIC);
      this.i += arithmetic[0].length;
      return;
    }
    if (next === "{") return this.brace();
    if (next === "[") refuse("'$[' isn't accepted: use $((...)), or single quotes if it is text");
    if (next === "\\" && s[this.i + 2] === "\n") refuse(HINT_CONTINUATION);
    if (!quoted && (next === "'" || next === '"')) refuse("a $'...' or $\"...\" string isn't accepted: use plain quotes, or printf for special characters");
    const parameter = this.match(PARAMETER);
    this.i += parameter ? parameter[0].length : 1;
    // Versions of bash disagree on what the second "$" of "$$(" starts.
    if (parameter?.[0] === "$$" && "({[".includes(s[this.i] || " ")) refuse("'$$' right before a bracket can't be judged: put a character between them");
  }

  substitution() {
    this.i += 2;
    const outer = this.heredoc;
    this.heredoc = null;
    this.enter();
    this.substitutions += 1;
    this.block([]);
    this.closeParen();
    this.substitutions -= 1;
    this.depth -= 1;
    this.heredoc = outer;
  }

  brace() {
    const { s } = this;
    const start = this.i;
    const head = this.match(BRACE_HEAD);
    if (!head) refuse(HINT_BRACE);
    this.enter();
    this.i += head[0].length;
    if (s[this.i] !== "}") {
      const operator = this.match(BRACE_OPERATOR);
      if (!operator) refuse(HINT_BRACE);
      this.i += operator[0].length;
    }
    while (s[this.i] !== "}") {
      const c = s[this.i];
      if (c === undefined || "'\"\x60<>(){\n".includes(c)) refuse(HINT_BRACE);
      if (c === "\\") {
        if (!"/.*?[]#%".includes(s[this.i + 1] || " ")) refuse(HINT_BRACE);
        this.i += 2;
      } else if (c === "$") this.dollar(false);
      else this.i += 1;
    }
    this.i += 1;
    // The loop above doesn't see what a nested $(...) consumed, so check the whole source text.
    if (s.slice(start, this.i).includes("'")) refuse(HINT_BRACE);
    this.depth -= 1;
  }
}

// Old versions of bash find the end of $(...) by counting parentheses, here-documents included.
function checkParentheses(body) {
  let open = 0;
  for (const c of body) {
    if (c === "(") open += 1;
    if (c === ")") open -= 1;
    if (open < 0) refuse("an unmatched ')' in a here-document inside $(...) can't be judged: write the text to a file first");
  }
}

// ---------------------------------------------------------------------------
// Pass 2, judge: finds the command word of one simple command.

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const SYNTAX_CHECKERS = new Set(["bash", "sh", "zsh", "dash"]);

// Reserved words the parser handles at the start of a command. After an assignment, "time" or
// another wrapper they are refused.
const RESERVED_WORDS = new Set([
  "if", "then", "elif", "else", "fi", "do", "done", "while", "until", "for", "case", "esac",
  "select", "function", "coproc", "!", "{", "}", "[[",
]);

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

// Refuses a denied command word, or one whose value isn't known before it runs.
// Returns its lowercased basename (macOS volumes ignore case).
function commandName(word) {
  const base = basename(word.text).toLowerCase();
  if (badFirst(base)) {
    refuse("'" + word.text + "' would EXECUTE an interpreter, test runner, heavy or a network fetch on this Mac");
  }
  if (word.odd || /[$\\\x60]/.test(word.text)) refuse("the command word '" + word.text + "' has an expansion or a backslash: write the command's name or path out in full");
  if (word.glob && word.text !== "[" && word.text !== "[[") refuse("the command word '" + word.text + "' has a glob or a brace: write the command's name or path out in full");
  return base;
}

// Judges a word that a command will run as shell text.
function judgeScriptWord(word, depth) {
  scanText(word.text, depth);
}

// Splits an env -S string into words by env's rules, which are not the shell's:
// only blanks and quotes are special here, and what else env gives a meaning
// (backslash escapes, ${NAME}, a # comment, other white space) is refused.
function splitEnvString(option, text) {
  if (option.glob || /[\\$\x60]|[^\S \t]/.test(text)) {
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
    while (words[i]?.assign) i += 1;
    if (i >= words.length) return;
    if (RESERVED_WORDS.has(reserved(words[i]))) refuse("'" + words[i].text + "' after an assignment or a wrapper such as time isn't accepted: put it at the start of the command");

    const name = commandName(words[i]);
    i += 1;
    if (SHELLS.has(name)) return judgeShell(words, i, name, depth);
    if (name === "source" || name === ".") {
      if (i < words.length) judgeScriptFile(words[i]);
      return;
    }
    if (name === "eval") {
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
  if (word.text === "-" || STREAM_PATH.test(normalisePath(word.text.toLowerCase()))) refuse("a shell reading its script from a stream can't be judged");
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
