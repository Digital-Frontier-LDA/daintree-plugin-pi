// Replays the real Pi terminal fixtures (fixtures/pi/, issue #3) through the
// same matching rules Daintree applies to a plugin agent's `detection` block.
//
// Matching rules are ported from a Daintree checkout at commit
// 1ad8463f3d, line for line except where noted below; daintreehq/daintree develop
// (b4c6f5a12975afa5efa7f7bc380ee2428fafa476) was re-checked against this
// port for lastLinesOffset and detectPrompt and matches:
//   - electron/services/pty/AgentPatternDetector.ts
//       stripAnsi, countNewlines, windowStartsInsideOsc, lastLinesOffset and
//       the windowing logic of detect() (raw path) and detectFromLines()
//       (visible-rows path, incl. the wrapped-line rescan).
//   - electron/services/pty/terminalActivityPatterns.ts
//       compilePatterns: new RegExp(pattern, "im") for every pattern tier.
//   - electron/services/pty/PromptDetector.ts detectPrompt (cursor line,
//       then last promptScanLineCount visible lines, per-line matching).
//   - electron/services/pty/CompletionDetector.ts detectCompletion (last
//       promptScanLineCount visible lines, per-line matching).
//   - electron/services/pty/BootDetector.ts isBootComplete (any
//       bootCompletePattern .test() on the stripped visible text).
//   - electron/services/pty/sessionIdCapture.ts (session id matcher).
//
// Known differences from Daintree (so "ported" is not "identical"):
//   - detectPrompt has no allowHistoryScan switch: the history scan is
//       always on (Daintree enables it once the prompt is stable).
//   - the session id matcher has no "last" or "stream" options: it returns
//       the first plausible match of one whole string.
//   - the visible-rows path uses the grid emulator below, which does NOT
//       scroll (see its header).
//
// The visible-rows path needs Daintree's @xterm/headless grid; here it is
// approximated with a minimal PTY grid emulator (documented below). That
// approximation, and everything that needs Daintree's own runtime
// (ActivityMonitor state machine, real xterm replay), is reported as NOT
// RUN — as node:test skips, never as passes. Round 2 adds two live fixtures (one real
// model call each, pinned model, provider slug redacted) that positively
// prove the working/completion patterns and capture tool execution,
// mid-turn cancellation, and the resume hint for a content session.
//
// Run with: node --test test/pi-state-replay.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { trustedPattern } from "./trusted-pattern.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "..", "fixtures", "pi");
const DTAINTREE_PIN = "a Daintree checkout at commit 1ad8463f3d";

// ---------------------------------------------------------------------------
// Ports of Daintree's matching rules (pinned to DTAINTREE_PIN; differences
// listed in the file header).
// ---------------------------------------------------------------------------

// AgentPatternDetector.ts: stripAnsi
function stripAnsi(text) {
  // Every pattern below requires a literal ESC; skip all passes when absent.
  if (!text.includes("\x1b")) {
    return text;
  }
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") // CSI sequences
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC sequences
    .replace(/\x1b[()][AB012]/g, "") // Character set designation
    .replace(/\x1b[=>]/g, "") // Keypad mode
    .replace(/\x1b[78]/g, "") // Save/restore cursor
    .replace(/\x1b[DME]/g, "") // Line control
    .replace(/\x1b[@-Z\\-_]/g, ""); // 7-bit C1 escapes
}

// AgentPatternDetector.ts: countNewlines
function countNewlines(text) {
  let count = 0;
  let index = -1;
  while ((index = text.indexOf("\n", index + 1)) !== -1) count++;
  return count;
}

// AgentPatternDetector.ts: windowStartsInsideOsc
function windowStartsInsideOsc(text, offset) {
  if (offset <= 0) return false;
  const esc = text.lastIndexOf("\x1b", offset - 1);
  if (esc === -1 || text[esc + 1] !== "]") return false;
  const bel = text.indexOf("\x07", esc);
  if (bel !== -1 && bel < offset) return false;
  const st = text.indexOf("\x1b\\", esc);
  if (st !== -1 && st < offset) return false;
  return true;
}

// AgentPatternDetector.ts: lastLinesOffset
function lastLinesOffset(text, lineCount) {
  let startOffset = 0;
  let searchFrom = text.length;
  for (let i = 0; i < lineCount; i++) {
    const nl = text.lastIndexOf("\n", searchFrom - 1);
    if (nl === -1) {
      return 0;
    }
    startOffset = nl + 1;
    searchFrom = nl;
  }
  return startOffset;
}

// terminalActivityPatterns.ts: compilePatterns
function compilePatterns(patterns) {
  const compiled = [];
  for (const pattern of patterns) {
    try {
      compiled.push(trustedPattern(pattern, "im"));
    } catch (err) {
      // trustedPattern's own refusals fail the test; Daintree warns
      // (DAINTREE_VERBOSE) and drops only invalid pattern syntax.
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  return compiled;
}

// AgentPatternDetector.ts: detect() — the raw rolling-buffer path.
function detectWorking(output, detection) {
  if (!output || output.length === 0) {
    return { isWorking: false, matchTier: "none" };
  }
  const scanLineCount = detection.scanLineCount ?? 10;
  const primaryPatterns = compilePatterns(detection.primaryPatterns ?? []);
  const fallbackPatterns = detection.fallbackPatterns
    ? compilePatterns(detection.fallbackPatterns)
    : [];
  // Window to the last N lines BEFORE stripping (Daintree strips only the
  // windowed slice), then widen once if the window shrank or started inside
  // an OSC payload.
  const offset = lastLinesOffset(output, scanLineCount);
  const windowed = output.slice(offset);
  let textToScan = stripAnsi(windowed);
  if (
    offset > 0 &&
    (countNewlines(textToScan) < scanLineCount - 1 || windowStartsInsideOsc(output, offset))
  ) {
    const widened = stripAnsi(output.slice(lastLinesOffset(output, scanLineCount * 4)));
    textToScan = widened.slice(lastLinesOffset(widened, scanLineCount));
  }
  for (const pattern of primaryPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(textToScan)) return { isWorking: true, matchTier: "primary" };
  }
  for (const pattern of fallbackPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(textToScan)) return { isWorking: true, matchTier: "fallback" };
  }
  return { isWorking: false, matchTier: "none" };
}

// AgentPatternDetector.ts: detectFromLines() — the rendered-rows path,
// including the wrapped-line rescan (rows joined without a separator).
function detectWorkingFromLines(lines, detection) {
  if (!lines || lines.length === 0) {
    return { isWorking: false, matchTier: "none" };
  }
  const scanLineCount = detection.scanLineCount ?? 10;
  const primaryPatterns = compilePatterns(detection.primaryPatterns ?? []);
  const fallbackPatterns = detection.fallbackPatterns
    ? compilePatterns(detection.fallbackPatterns)
    : [];
  const match = (text, bank) => {
    for (const pattern of bank) {
      pattern.lastIndex = 0;
      if (pattern.test(text)) return true;
    }
    return false;
  };
  const cleanedLines = lines.slice(-scanLineCount).map((line) => stripAnsi(line));
  if (match(cleanedLines.join("\n"), primaryPatterns)) {
    return { isWorking: true, matchTier: "primary" };
  }
  if (fallbackPatterns.length && match(cleanedLines.join("\n"), fallbackPatterns)) {
    return { isWorking: true, matchTier: "fallback" };
  }
  if (cleanedLines.length < 2) return { isWorking: false, matchTier: "none" };
  if (match(cleanedLines.join(""), primaryPatterns)) {
    return { isWorking: true, matchTier: "primary" };
  }
  if (fallbackPatterns.length && match(cleanedLines.join(""), fallbackPatterns)) {
    return { isWorking: true, matchTier: "fallback" };
  }
  return { isWorking: false, matchTier: "none" };
}

// PromptDetector.ts: detectPrompt (history scan allowed — Daintree enables
// it after the prompt has been stable/quiet; the cursor line is the
// emulator's cursor row, an approximation of getCursorLine()).
function detectPrompt(lines, detection, cursorLine) {
  const promptScanLineCount = detection.promptScanLineCount ?? 6;
  const promptPatterns = compilePatterns(detection.promptPatterns ?? []);
  const promptHintPatterns = compilePatterns(detection.promptHintPatterns ?? []);
  const confidence = detection.promptConfidence ?? 0.85;
  const cleanCursor = cursorLine !== null && cursorLine !== undefined ? stripAnsi(cursorLine) : null;
  if (cleanCursor !== null) {
    for (const pattern of promptPatterns) {
      if (cleanCursor.match(pattern)) return { isPrompt: true, confidence };
    }
    for (const pattern of promptHintPatterns) {
      if (cleanCursor.match(pattern)) return { isPrompt: true, confidence };
    }
  }
  const scanCount = Math.min(promptScanLineCount, lines.length);
  const cleanScanLines = lines.slice(-scanCount).map((line) => stripAnsi(line));
  for (const cleanLine of cleanScanLines) {
    for (const pattern of promptHintPatterns) {
      if (cleanLine.match(pattern)) return { isPrompt: true, confidence };
    }
  }
  for (const cleanLine of cleanScanLines) {
    for (const pattern of promptPatterns) {
      if (cleanLine.match(pattern)) return { isPrompt: true, confidence: confidence * 0.8 };
    }
  }
  return { isPrompt: false, confidence: 0 };
}

// CompletionDetector.ts: detectCompletion (boolean part; cost/token
// extraction is irrelevant for replay).
function detectCompletion(lines, detection) {
  const patterns = compilePatterns(detection.completionPatterns ?? []);
  if (patterns.length === 0) return { isCompletion: false };
  const scanLines = lines.slice(-(detection.promptScanLineCount ?? 6)).map((l) => stripAnsi(l));
  for (const cleanLine of scanLines) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      if (pattern.test(cleanLine)) return { isCompletion: true };
    }
  }
  return { isCompletion: false };
}

// BootDetector.ts: isBootComplete (Daintree feeds it the stripped visible
// text: stripAnsi(getVisibleLines(n).join(" "))).
function isBootComplete(visibleLines, detection) {
  const patterns = compilePatterns(detection.bootCompletePatterns ?? []);
  if (patterns.length === 0) return false;
  const text = stripAnsi(visibleLines.join(" "));
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

// sessionIdCapture.ts (daintreehq/daintree develop
// b4c6f5a12975afa5efa7f7bc380ee2428fafa476): Daintree compiles a plugin's
// resume.sessionIdPattern with new RegExp(pattern, "gd") and takes capture
// group 1 of the first plausible match — a capture that starts with '-'
// (an echoed flag, not an id) or holds a control byte is skipped.
function isPlausibleSessionId(captured) {
  return !!captured && !captured.startsWith("-") && !/\p{Cc}/u.test(captured);
}
function daintreeSessionIdMatcher(patternSource) {
  if (!patternSource) return null;
  let pattern;
  try {
    pattern = trustedPattern(patternSource, "gd");
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return null;
  }
  return (raw) => {
    const stripped = stripAnsi(raw);
    pattern.lastIndex = 0;
    for (let match = pattern.exec(stripped); match !== null; match = pattern.exec(stripped)) {
      // Zero-width match guard, same as Daintree's matcher.
      if (match[0].length === 0) pattern.lastIndex += 1;
      if (!isPlausibleSessionId(match[1])) continue;
      return match[1]; // first plausible capture, group 1
    }
    return null;
  };
}

// SGR state as Daintree's input-line reader keeps it
// (shared/utils/terminalInputLine.ts at daintreehq/daintree v0.55.0, applySgr):
// fg/bg as a palette index or the SGR parameters, "" for the default.
const SGR_PLAIN = Object.freeze({ dim: false, inverse: false, bg: "", fg: "" });
function extendedFg(args) {
  if (args[0] === "5" && args[1] !== undefined && args[1] !== "") return String(Number(args[1]));
  return ["38", ...args].join(";");
}
function applySgr(state, params) {
  if (params === "") return SGR_PLAIN;
  let { dim, inverse, bg, fg } = state;
  const parts = params.split(";");
  for (let i = 0; i < parts.length; i++) {
    const code = Number(parts[i].split(":")[0]);
    if ((code === 38 || code === 48 || code === 58) && !parts[i].includes(":")) {
      const args = parts[i + 1] === "5" ? 2 : parts[i + 1] === "2" ? 4 : 0;
      if (code === 48) bg = parts.slice(i, i + args + 1).join(";");
      if (code === 38) fg = extendedFg(parts.slice(i + 1, i + args + 1));
      i += args;
    } else if (code === 38) fg = extendedFg(parts[i].split(":").slice(1));
    else if (code === 39) fg = "";
    else if (code >= 30 && code <= 37) fg = String(code - 30);
    else if (code >= 90 && code <= 97) fg = String(code - 82);
    else if (code === 48) bg = parts[i];
    else if (code === 49) bg = "";
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) bg = String(code);
    else if (code === 0) { dim = false; inverse = false; bg = ""; fg = ""; }
    else if (code === 2) dim = true;
    else if (code === 22) dim = false;
    else if (code === 7) inverse = true;
    else if (code === 27) inverse = false;
  }
  return Object.freeze({ dim, inverse, bg, fg });
}

// ---------------------------------------------------------------------------
// Minimal PTY grid emulator — a documented approximation of the
// @xterm/headless buffer Daintree's getVisibleLines() reads. Handles exactly
// the sequences the Pi 1.11.0 fixtures emit: CUP (absolute and relative),
// EL/ED clears, RIS, CR/LF/BS, deferred auto-wrap, and skips SGR, DEC mode
// sets (?1049h alt-screen, ?2004h, ?2026h, ...), OSC (all BEL/ST-terminated
// in these fixtures) and unknown CSI. Alt-screen switching is ignored: Pi
// fully redraws on entry and on exit, so the last writer to each cell wins.
// NOT a general terminal emulator — if Pi ever emits sequences this does not
// model, the fixture sanity assertions below fail loudly.
// It does NOT scroll: a line feed or wrap on the last row stays on the last
// row and overwrites it, where a real terminal would scroll the grid up. A
// fixture that writes past the bottom row (regular-6020 does, after its
// composer echo) therefore renders unreliable screens from that point; the
// tests only make "not working" claims on those screens.
// ---------------------------------------------------------------------------
function makeTerminal(rows, cols) {
  const blank = () => Array.from({ length: rows }, () => Array(cols).fill(" "));
  // Cell attributes, kept beside the characters for the input-line reader
  // below (SGR is parsed as Daintree's applySgr does; nothing else reads it).
  let sgr = SGR_PLAIN;
  const plainAttrs = () => Array.from({ length: rows }, () => Array.from({ length: cols }, () => SGR_PLAIN));
  const erased = () => ({ ...SGR_PLAIN, bg: sgr.bg });
  let attrs = plainAttrs();
  let grid = blank();
  let curRow = 0;
  let curCol = 0;
  let wrapPending = false;
  const clampPos = (r, c) => {
    curRow = Math.max(0, Math.min(rows - 1, r));
    curCol = Math.max(0, Math.min(cols - 1, c));
    wrapPending = false;
  };
  const feed = (data) => {
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === "\x1b") {
        if (data.startsWith("\x1b[", i)) {
          // Skip to the CSI final byte (0x40-0x7e); abort if the sequence
          // runs into control characters (then fall through to the skips).
          let end = -1;
          for (let j = i + 2; j < data.length; j++) {
            const code = data.charCodeAt(j);
            if (code === 0x1b || code === 0x07 || code === 0x0a) break;
            if (code >= 0x40 && code <= 0x7e) {
              end = j;
              break;
            }
          }
          if (end !== -1) {
            const body = data.slice(i + 2, end).replace(/^[?]/, "");
            const params = body
              .split(";")
              .filter((p) => p.length > 0)
              .map(Number)
              .filter(Number.isFinite);
            const p0 = params.length > 0 ? params[0] : undefined;
            const p1 = params.length > 1 ? params[1] : undefined;
            switch (data[end]) {
              case "H":
              case "f":
                clampPos((p0 || 1) - 1, (p1 || 1) - 1);
                break;
              case "A":
                clampPos(curRow - (p0 || 1), curCol);
                break;
              case "B":
                clampPos(curRow + (p0 || 1), curCol);
                break;
              case "C":
                clampPos(curRow, curCol + (p0 || 1));
                break;
              case "D":
                clampPos(curRow, curCol - (p0 || 1));
                break;
              case "G":
                clampPos(curRow, (p0 || 1) - 1);
                break;
              case "m":
                sgr = applySgr(sgr, data.slice(i + 2, end));
                break;
              case "K": {
                const mode = p0 === undefined ? 0 : p0;
                if (mode === 2 || mode === 0) for (let c = mode === 2 ? 0 : curCol; c < cols; c++) { grid[curRow][c] = " "; attrs[curRow][c] = erased(); }
                else if (mode === 1) for (let c = 0; c <= curCol; c++) { grid[curRow][c] = " "; attrs[curRow][c] = erased(); }
                break;
              }
              case "J": {
                const mode = p0 === undefined ? 0 : p0;
                if (mode === 2) {
                  grid = blank();
                  attrs = plainAttrs();
                } else if (mode === 0) {
                  for (let c = curCol; c < cols; c++) { grid[curRow][c] = " "; attrs[curRow][c] = erased(); }
                  for (let r = curRow + 1; r < rows; r++) { grid[r].fill(" "); attrs[r] = attrs[r].map(erased); }
                } else if (mode === 1) {
                  for (let r = 0; r < curRow; r++) { grid[r].fill(" "); attrs[r] = attrs[r].map(erased); }
                  for (let c = 0; c <= curCol; c++) { grid[curRow][c] = " "; attrs[curRow][c] = erased(); }
                }
                break;
              }
              default:
                break; // SGR, mode sets (?1049h, ?2004h, ?2026h, ...), unknown: no visible effect
            }
            i = end + 1;
            continue;
          }
        }
        // OSC sequence (all OSCs in these fixtures are BEL-terminated).
        const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(data.slice(i));
        if (osc) {
          i += osc[0].length;
          continue;
        }
        i += 2; // other two-byte escapes (\x1b=, \x1bM, stray ESC ...)
        continue;
      }
      if (ch === "\x0c") {
        grid = blank();
        attrs = plainAttrs();
        curRow = 0;
        curCol = 0;
        wrapPending = false;
        i += 1;
        continue;
      }
      if (ch === "\r") {
        curCol = 0;
        wrapPending = false;
        i += 1;
        continue;
      }
      if (ch === "\n") {
        curRow = Math.min(rows - 1, curRow + 1);
        curCol = 0;
        wrapPending = false;
        i += 1;
        continue;
      }
      if (ch === "\x08") {
        curCol = Math.max(0, curCol - 1);
        wrapPending = false;
        i += 1;
        continue;
      }
      if (wrapPending) {
        curRow = Math.min(rows - 1, curRow + 1);
        curCol = 0;
        wrapPending = false;
      }
      grid[curRow][curCol] = ch;
      attrs[curRow][curCol] = sgr;
      curCol += 1;
      if (curCol >= cols) {
        curCol = cols - 1;
        wrapPending = true;
      }
      i += 1;
    }
  };
  return {
    feed,
    lines: () => grid.map((cells) => cells.join("").replace(/\s+$/g, "")),
    cursorLine: () => grid[curRow].join("").replace(/\s+$/g, ""),
    cells: () => grid.map((row, r) => row.map((char, c) => ({ char, ...attrs[r][c] }))),
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const FIXTURES = ["regular-12040", "regular-6020", "fullscreen-12040", "fullscreen-6020"];

// Round 2 live fixtures: one real model call each (pinned model, provider
// slug redacted in the stream), captured with tools/capture-pi-live-fixtures.sh
// under the real HOME (Pi resolves its own configured provider; no credential
// is read, printed, or copied) and a per-run --session-dir mktemp -d outside
// the real agent directory. They positively prove primaryPatterns (working
// spinner) and completionPatterns (token/cost footer), and capture the
// tool-execution screen, a mid-turn Esc cancellation, and the resume hint
// for a session WITH content.
const LIVE_FIXTURES = ["live-regular-12040", "live-fullscreen-12040"];

const manifest = JSON.parse(readFileSync(path.join(HERE, "..", "plugin.json"), "utf8"));
const agent = manifest.contributes.agents.find((a) => a.id === "pi");
assert.ok(agent, "plugin.json contributes a pi agent");
const det = agent.detection;

function loadFixture(name) {
  const raw = readFileSync(path.join(FIX, `${name}.raw`), "utf8");
  const meta = JSON.parse(readFileSync(path.join(FIX, `${name}.json`), "utf8"));
  return { raw, meta };
}

// True when `phrase` occurs in `text`, allowing a line wrap (with or without
// the wrapping space) between any two words — the narrow 60-column fixtures
// wrap long UI lines, and Daintree's wrapped-line rescan exists for exactly
// this shape.
function phraseMatches(text, phrase) {
  const words = phrase.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = trustedPattern(words.join("\\s+"), "im");
  return re.test(text);
}

// Rebuild the grid from scratch up to a string offset (fresh terminal per
// boundary — cheap at fixture sizes).
function screenAt(raw, meta, offset) {
  const term = makeTerminal(meta.terminal.rows, meta.terminal.cols);
  term.feed(raw.slice(0, offset));
  return { lines: term.lines(), cursorLine: term.cursorLine() };
}

// ---------------------------------------------------------------------------
// Port-fidelity checks (pure functions, no Daintree runtime needed)
// ---------------------------------------------------------------------------
test("port fidelity: stripAnsi handles CSI, OSC, and no-escape text", () => {
  assert.equal(stripAnsi("\x1b[31mred\x1b[0m"), "red");
  assert.equal(stripAnsi("\x1b]0;title\x07body"), "body");
  assert.equal(stripAnsi("\x1b]0;ti\x1b\\tle"), "tle");
  assert.equal(stripAnsi("no escapes"), "no escapes");
  const same = "no escapes";
  assert.equal(stripAnsi(same), same); // fast path returns the same string
});

test("port fidelity: lastLinesOffset windows the last N newline-separated lines", () => {
  assert.equal(lastLinesOffset("a\nb\nc", 2), 2); // "b\nc"
  assert.equal(lastLinesOffset("single", 10), 0); // fewer than N lines: whole string
  assert.equal(lastLinesOffset("a\nb\nc\nd\ne", 2), 6); // "d\ne"
});

test("port fidelity: an OSC payload with newlines does not steal the scan window", () => {
  // 30 newlines inside the OSC payload, then a short tail. The naive
  // last-10-raw-lines window lands inside the OSC; Daintree's strip-then-
  // widen logic must recover the real last stripped lines.
  const osc = "\x1b]0;" + "junk\n".repeat(30) + "\x07";
  const tail = "TAILJ\n";
  const text = osc + tail;
  const good = { primaryPatterns: ["TAILJ"], scanLineCount: 10 };
  const bad = { primaryPatterns: ["junk"], scanLineCount: 10 };
  assert.equal(detectWorking(text, good).matchTier, "primary"); // tail is visible
  assert.equal(detectWorking(text, bad).matchTier, "none"); // OSC content is stripped away
});

// ---------------------------------------------------------------------------
// Per-fixture replay
// ---------------------------------------------------------------------------
for (const name of FIXTURES) {
  const { raw, meta } = loadFixture(name);

  test(`fixture ${name}: metadata, redaction, and marks are sound`, () => {
    assert.equal(meta.piVersion, "1.11.0", "fixture pins Pi 1.11.0");
    assert.equal(meta.terminal.cols, name.includes("120") ? 120 : 60);
    assert.equal(meta.terminal.rows, name.includes("40") ? 40 : 20);
    assert.equal(meta.displayMode, name.startsWith("regular") ? "regular" : "fullscreen");
    assert.equal(meta.modelCalls, 0);
    // Redaction: the stream may hold no /Users/ path other than the
    // redacted /Users/pi-user marker, and no throwaway temp suffix
    // (pi-fx.XXXXXX). The check itself names nothing personal.
    const usersPaths = raw.match(/\/Users\/[^\s"'`)\]]+/g) ?? [];
    assert.ok(usersPaths.length > 0, "redacted home marker present in stream");
    assert.ok(
      usersPaths.every((p) => p.startsWith("/Users/pi-user")),
      `no /Users/ path other than the redacted /Users/pi-user (${usersPaths.length} found)`
    );
    assert.ok(!/pi-fx\.[A-Za-z0-9]{6}/.test(raw), "no throwaway temp suffix (pi-fx.XXXXXX)");
    const { composerEcho, errorStart, quitTitle } = meta.marks;
    assert.ok(composerEcho > 0 && composerEcho < errorStart && errorStart < quitTitle && quitTitle < raw.length,
      `marks are ordered and in range (${composerEcho} < ${errorStart} < ${quitTitle} < ${raw.length})`);
  });

  test(`fixture ${name}: the real stream holds the 1.11.0 banner, idle context line, and provider error`, () => {
    // The raw stream is the byte history of everything Pi drew (redraws
    // included), so these are "was it ever on the screen" checks — robust in
    // both display modes (fullscreen redraws in place without newlines).
    const stripped = stripAnsi(raw);
    assert.ok(stripped.includes("v1.11.0"), "version banner in stream");
    assert.ok(phraseMatches(stripped, "Press ctrl+o to show full startup help and loaded resources."), "startup help line in stream (wrap-tolerant)");
    assert.ok(phraseMatches(stripped, "Pi can explain its own features"), "self-explain help line in stream (wrap-tolerant)");
    assert.ok(phraseMatches(stripped, "Error: No API key found for the selected model."), "provider error (no credentials) in stream (wrap-tolerant)");
    const contextLine = stripped.split("\n").find((l) => l.includes("0.0%/0 (auto)"));
    assert.ok(contextLine, "idle context line (0.0%/0 (auto)) present in stream");
  });

  test(`fixture ${name}: bootCompletePatterns match the real startup`, () => {
    // Both of Daintree's boot paths: the raw-chunk check (BootDetector on
    // stripped data) and the visible-lines check (getVisibleLines join).
    const bootRaw = stripAnsi(raw.slice(0, meta.marks.composerEcho));
    assert.ok(
      det.bootCompletePatterns.some((p) => {
        const re = trustedPattern(p, "im");
        re.lastIndex = 0;
        return re.test(bootRaw);
      }),
      "a bootCompletePattern matches the raw startup stream"
    );
    const boot = screenAt(raw, meta, meta.marks.composerEcho);
    assert.ok(isBootComplete(boot.lines, det), "boot complete on the rendered startup screen");
  });

  test(`fixture ${name}: every bootCompletePattern matches the real startup individually`, () => {
    // Failure sensitivity: breaking ANY single bootCompletePattern must fail
    // this test (the aggregate .some() checks above can hide a dead
    // pattern). Every fixture's startup stream holds both boot lines whole:
    // the longest is 59 columns, inside every capture width.
    const bootRaw = stripAnsi(raw.slice(0, meta.marks.composerEcho));
    for (const p of det.bootCompletePatterns) {
      const re = trustedPattern(p, "im");
      assert.ok(re.test(bootRaw), `bootCompletePattern ${JSON.stringify(p)} alone matches the raw startup stream`);
    }
  });

  test(`fixture ${name}: detectPrompt (PromptDetector port) runs on the real emulated rows`, () => {
    // Daintree's PromptDetector (ported detectPrompt) on REAL fixture rows:
    // the rendered idle screen holds the 'N%/…' context row that
    // promptPatterns target (located by its visible shape, not by the
    // pattern — so a wrong pattern cannot hide itself), and Daintree's
    // last-promptScanLineCount-row scan ending at that row must read a
    // prompt. The cursor row is passed as Daintree's getCursorLine()
    // approximation. Whether the context row sits inside the
    // last-N-visible-rows window of the FULL screen is layout-dependent
    // (bottom-anchored fullscreen frame vs top-anchored frame in a tall
    // regular pane), so the full-screen verdict is asserted only for
    // consistency.
    const idle = screenAt(raw, meta, meta.marks.composerEcho);
    const rows = idle.lines;
    const contextRow = rows.findIndex((l) => /^\s*\d+(?:\.\d+)?%\/\S+/.test(stripAnsi(l)));
    assert.ok(contextRow >= 0, `the rendered idle screen holds the 'N%/…' context row (of ${rows.length} rows)`);
    const windowed = detectPrompt(rows.slice(0, contextRow + 1), det, null);
    assert.equal(windowed.isPrompt, true, "the last promptScanLineCount emulated rows through the context row read as a prompt");
    assert.equal(windowed.confidence, 0.7 * 0.8, "the line-scan match carries promptConfidence 0.7 times the documented 0.8 factor");
    const full = detectPrompt(rows, det, idle.cursorLine);
    const insideWindow = contextRow >= rows.length - (det.promptScanLineCount ?? 6);
    if (insideWindow) {
      assert.equal(full.isPrompt, true, "full-screen call (rows + cursor row) reads the in-window context row as a prompt");
    } else {
      assert.ok(!full.isPrompt || full.confidence > 0, "full-screen call is consistent (a match reports its confidence)");
    }
  });

  test(`fixture ${name}: no working state at any PTY chunk boundary (raw path)`, () => {
    // Replay split PTY chunks: the rolling buffer can end anywhere — mid-line,
    // mid-ANSI-sequence, or at a fixed-size read boundary (PTY reads are not
    // line-aligned); no such prefix may read as working (no model call ever
    // happened in these captures).
    const boundaries = new Set([meta.marks.composerEcho, meta.marks.errorStart, meta.marks.quitTitle, raw.length]);
    for (let off = 512; off < raw.length; off += 512) boundaries.add(off);
    let off = 0;
    while ((off = raw.indexOf("\n", off)) !== -1) {
      boundaries.add(off + 1);
      off += 1;
    }
    for (const b of [...boundaries].sort((x, y) => x - y)) {
      const result = detectWorking(raw.slice(0, b), det);
      if (result.isWorking) {
        assert.fail(`false working state at byte ${b}: ${JSON.stringify(result)}`);
      }
    }
  });

  test(`fixture ${name}: no working state on the rendered screen (lines path)`, () => {
    for (const [label, at] of [
      ["idle input", meta.marks.composerEcho],
      ["provider error", meta.marks.errorStart],
      ["post-quit", meta.marks.quitTitle],
      ["end of capture", raw.length],
    ]) {
      const screen = screenAt(raw, meta, at);
      const result = detectWorkingFromLines(screen.lines, det);
      assert.equal(result.matchTier, "none", `no working state on the ${label} screen`);
    }
  });

  test(`fixture ${name}: promptPatterns match the rendered idle context line`, () => {
    // The pattern must match the line Pi actually renders as its context bar
    // ("0.0%/0 (auto) ... unknown") in BOTH display modes. Checked against
    // the rendered grid (the xterm-visible-rows approximation), not a raw
    // line window — fullscreen emits no newlines until quit, so the raw
    // stream is not line-structured there.
    const idle = screenAt(raw, meta, meta.marks.composerEcho);
    const promptPatterns = compilePatterns(det.promptPatterns);
    assert.ok(
      idle.lines.some((line) => promptPatterns.some((re) => { re.lastIndex = 0; return re.test(line); })),
      `promptPatterns match the rendered idle context line in ${meta.displayMode} mode`
    );
  });

  test(`fixture ${name}: Daintree's raw-path prompt window works in regular mode and degrades in fullscreen`, () => {
    // Documented fixture property (verified, not assumed): regular mode
    // terminates its lines, so Daintree's last-N-raw-lines window sees the
    // context line; fullscreen mode emits no newlines during the interactive
    // phase (absolute cursor addressing), so the raw path scans the whole
    // accumulated stream instead of the last N lines.
    const idleRaw = raw.slice(0, meta.marks.composerEcho);
    if (meta.displayMode === "regular") {
      const promptPatterns = compilePatterns(det.promptPatterns);
      const tail = stripAnsi(idleRaw).split("\n").slice(-6);
      assert.ok(
        tail.some((line) => promptPatterns.some((re) => { re.lastIndex = 0; return re.test(line); })),
        "the last 6 stripped raw lines (Daintree's prompt window) hold the context line in regular mode"
      );
    } else {
      assert.ok(idleRaw.split("\n").length < 3, "fullscreen interactive phase emits no newlines (raw path degrades)");
    }
  });

  test(`fixture ${name}: completion pattern never matches (no turn completed)`, () => {
    for (const line of raw.split("\n")) {
      assert.equal(detectCompletion([line], det).isCompletion, false, `completion must not match: ${JSON.stringify(line.slice(0, 80))}`);
    }
  });

  test(`fixture ${name}: 1.11.0 prints no pi --session resume hint on /quit (no-credential session)`, () => {
    assert.ok(!/pi --session \S+/.test(raw), "no resume hint anywhere in the capture");
    assert.ok(raw.slice(meta.marks.quitTitle).length > 0, "post-quit region is non-empty");
  });
}

// ---------------------------------------------------------------------------
// Live fixtures: round 2 (one real model call each)
// ---------------------------------------------------------------------------
for (const name of LIVE_FIXTURES) {
  const { raw, meta } = loadFixture(name);
  const isRegular = meta.displayMode === "regular";

  test(`fixture ${name}: live metadata, redaction, and marks are sound`, () => {
    assert.equal(meta.piVersion, "1.11.0", "fixture pins Pi 1.11.0");
    assert.equal(meta.modelCalls, 1, "exactly one model turn");
    assert.equal(meta.terminal.cols, 120);
    assert.equal(meta.terminal.rows, 40);
    assert.equal(meta.displayMode, name.startsWith("live-regular") ? "regular" : "fullscreen");
    assert.match(meta.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "content session id recorded");
    // Redaction: no /Users/ path, no throwaway temp suffix, only the two
    // redaction markers may name a temp dir, the provider position holds the
    // redacted marker, and no installed skill name survives (every 'skill'
    // occurrence is a bare token; the original names are not named here
    // because they may include internal tools).
    assert.ok(!/\/Users\//.test(raw), "no /Users/ path in stream");
    assert.ok(!/pi-fx2\.[A-Za-z0-9]{6}/.test(raw), "no throwaway cwd suffix");
    assert.ok(!/pi-sess\.[A-Za-z0-9]{6}/.test(raw), "no throwaway session-dir suffix");
    const noMarkers = raw.replaceAll("/tmp/pi-live-home", "").replaceAll("/tmp/pi-live-sess", "");
    assert.ok(!/\/(private\/)?tmp\//.test(noMarkers), "only the redaction markers name temp dirs");
    assert.ok(/provider\) qwen3\.8-27b-thinking/.test(stripAnsi(raw)), "redacted provider marker present in the context/footer line");
    // No installed skill name may survive: the redacted list is present and
    // every 'skill' occurrence is a bare token (the original names are not
    // named here because they may include internal tools). Mode-independent:
    // fullscreen strips to one giant line, so this is checked on the whole
    // stripped text, not per line.
    const strippedFull = stripAnsi(raw);
    assert.ok(strippedFull.includes("skill,"), "the redacted skill list is present");
    assert.ok(
      !/skill[A-Za-z0-9-]/.test(strippedFull) && !/[A-Za-z0-9-]skill/.test(strippedFull),
      "no surviving skill name (every 'skill' occurrence is a bare token)"
    );
    // Marks: each recorded offset must land on its phrase (pins the offset
    // against any char-vs-byte counting difference), and they are ordered.
    for (const [key, phrase] of Object.entries(meta.marks)) {
      if (!key.endsWith("Phrase")) continue;
      const off = meta.marks[key.replace(/Phrase$/, "")];
      assert.ok(Number.isInteger(off) && off > 0, `${key.replace(/Phrase$/, "")} is a positive offset`);
      assert.ok(raw.startsWith(phrase, off), `${key.replace(/Phrase$/, "")} offset ${off} lands on its phrase`);
    }
    const order = isRegular
      ? ["composerEcho", "workingStart", "completionFooter", "quitTitle", "resumeHint"]
      : ["composerEcho", "workingStart", "toolStart", "toolDone", "cancel", "completionFooter", "quitTitle", "resumeHint"];
    const offsets = order.map((k) => meta.marks[k]);
    assert.ok(
      offsets.every((o, i) => i === 0 || o > offsets[i - 1]),
      `marks are ordered: ${order.join(" < ")} (got ${offsets.join(", ")})`
    );
    assert.ok(offsets[offsets.length - 1] < raw.length, "last mark is in range");
  });

  test(`fixture ${name}: every bootCompletePattern matches the real startup individually`, () => {
    // Failure sensitivity: breaking ANY single bootCompletePattern must fail
    // this test (the aggregate .some() checks can hide a dead pattern). Both
    // live captures are 120 columns, so both boot lines sit whole in the
    // startup stream (no wrap inside either phrase).
    const bootRaw = stripAnsi(raw.slice(0, meta.marks.composerEcho));
    for (const p of det.bootCompletePatterns) {
      const re = trustedPattern(p, "im");
      assert.ok(re.test(bootRaw), `bootCompletePattern ${JSON.stringify(p)} alone matches the raw startup stream`);
    }
  });

  test(`fixture ${name}: detectPrompt (PromptDetector port) runs on the real emulated rows`, () => {
    // Same contract as the round-1 fixtures: the 'N%/…' context row that
    // promptPatterns target (located by its visible shape, not by the
    // pattern — so a wrong pattern cannot hide itself) is fed to Daintree's
    // last-promptScanLineCount-row scan and must read as a prompt. Where the
    // emulated grid shows the context row at the idle offset, the scan runs
    // on the grid rows (the cursor row passed as the getCursorLine()
    // approximation; the full-screen verdict is layout-dependent, so it is
    // asserted only for consistency). Documented layout case: in
    // live-fullscreen the context row is drawn AFTER the composer echo, so
    // at the idle offset the emulated grid holds no 'N%/…' row yet — the
    // scan then runs on the context line read verbatim from the capture
    // stream (the last-N-rows window of a one-line slice).
    const idle = screenAt(raw, meta, meta.marks.composerEcho);
    const rows = idle.lines;
    const contextRow = rows.findIndex((l) => /^\s*\d+(?:\.\d+)?%\/\S+/.test(stripAnsi(l)));
    let scanLines;
    let fullCall = null;
    if (contextRow >= 0) {
      scanLines = rows.slice(0, contextRow + 1); // window ends at the context row
      fullCall = detectPrompt(rows, det, idle.cursorLine);
    } else {
      const m = /\d+(?:\.\d+)?%\/\S+.*?\(auto\)/.exec(stripAnsi(raw));
      assert.ok(m, "the capture stream holds the 'N%/…(auto)' context line");
      scanLines = [m[0].slice(0, 120)];
    }
    const windowed = detectPrompt(scanLines, det, null);
    assert.equal(windowed.isPrompt, true, "the last promptScanLineCount rows through the context line read as a prompt");
    assert.equal(windowed.confidence, 0.7 * 0.8, "the line-scan match carries promptConfidence 0.7 times the documented 0.8 factor");
    if (fullCall) {
      const insideWindow = contextRow >= rows.length - (det.promptScanLineCount ?? 6);
      if (insideWindow) {
        assert.equal(fullCall.isPrompt, true, "full-screen call (rows + cursor row) reads the in-window context row as a prompt");
      } else {
        assert.ok(!fullCall.isPrompt || fullCall.confidence > 0, "full-screen call is consistent (a match reports its confidence)");
      }
    }
  });

  test(`fixture ${name}: primaryPatterns positively match the live working screen`, () => {
    // The positive proof that round 1 could not give: a real model turn drew
    // the braille spinner + 'Working' status. Daintree's RAW path
    // (last-N-raw-lines window, ported) reads it in BOTH display modes.
    const at = meta.marks.workingStart + 12; // just after the spinner line is drawn
    assert.equal(detectWorking(raw.slice(0, at), det).matchTier, "primary", "raw path reads working on the live capture");
    // And the spinner line is on the rendered screen (any grid line).
    const screen = screenAt(raw, meta, at);
    const pats = compilePatterns(det.primaryPatterns);
    const workingRow = screen.lines.findIndex((line) =>
      pats.some((re) => {
        re.lastIndex = 0;
        return re.test(line);
      })
    );
    assert.ok(workingRow >= 0, `the live braille+Working line is on the rendered screen (row ${workingRow} of ${screen.lines.length})`);
    if (!isRegular) {
      // Fullscreen: the frame is bottom-anchored, so Daintree's
      // last-N-visible-lines window (detectFromLines, ported) holds the
      // spinner — the rendered path reads working too.
      assert.equal(detectWorkingFromLines(screen.lines, det).matchTier, "primary", "rendered path reads working (bottom-anchored frame)");
    } else {
      // Regular 40-row pane: the frame is drawn below the boot text
      // (top-anchored — same layout round 1 documented for the idle frame),
      // so its position relative to the bottom window is layout-dependent;
      // report where the emulator put it (the raw path above is the
      // detection that works for this layout).
      console.log(`info: ${name} — live working spinner at rendered row ${workingRow} of ${screen.lines.length}; last-${det.scanLineCount}-line window reads working: ${detectWorkingFromLines(screen.lines, det).matchTier}`);
    }
  });

  test(`fixture ${name}: the working state follows the real turn (on, then off)`, () => {
    if (isRegular) {
      // Once the turn completes the frame is redrawn as a plain border:
      // Daintree's last-N-visible-lines window (ported) no longer reads
      // working. (The stale spinner line remains ABOVE the frame in the
      // grid — regular mode keeps on-screen history; it is outside the
      // window in this fixture and is runtime territory either way.)
      const screen = screenAt(raw, meta, meta.marks.completionFooter + 20);
      assert.equal(detectWorkingFromLines(screen.lines, det).matchTier, "none", "rendered window no longer reads working after completion");
    } else {
      // A braille+Working frame was drawn between tool completion and the
      // abort: the spinner ran again for the turn's final response.
      const between = stripAnsi(raw.slice(meta.marks.toolDone, meta.marks.cancel));
      const pats = compilePatterns(det.primaryPatterns);
      assert.ok(
        pats.some((re) => {
          re.lastIndex = 0;
          return re.test(between);
        }),
        "a braille+Working frame was drawn post-tool, pre-abort"
      );
      // The abort redraw settles by the time the post-turn frame (footer)
      // is drawn: the rendered window no longer reads working.
      const screen = screenAt(raw, meta, meta.marks.completionFooter + 40);
      assert.equal(detectWorkingFromLines(screen.lines, det).matchTier, "none", "rendered window no longer reads working after the abort");
      // Documented fullscreen raw-path degradation: the interactive phase is
      // newline-free, so the last-N-raw-lines window is the whole accumulated
      // stream and keeps reading the stale spinner text right at the abort.
      assert.equal(detectWorking(raw.slice(0, meta.marks.cancel + 40), det).matchTier, "primary", "raw path degrades in fullscreen (stale working text stays in the window)");
    }
  });

  test(`fixture ${name}: completionPatterns positively match the live token/cost footer`, () => {
    // Round 1's completion patterns were negatively controlled only; the live
    // capture shows the real footer ('↑…k ↓… $…') and it must read as
    // completion. In live-fullscreen the footer renders after the ABORTED
    // turn (documented: Pi prints the token/cost line either way).
    const footer = stripAnsi(raw).split("\n").find((l) => l.trim().startsWith("↑"));
    assert.ok(footer, "footer line present in the stripped stream");
    assert.equal(detectCompletion([footer], det).isCompletion, true, "the live footer line matches completionPatterns (positive proof)");
    const screen = screenAt(raw, meta, meta.marks.completionFooter + 40);
    if (!isRegular) {
      // Fullscreen: bottom-anchored frame — the footer line is inside
      // Daintree's last-promptScanLineCount visible rows.
      assert.equal(detectCompletion(screen.lines, det).isCompletion, true, "rendered window reads completion (bottom-anchored frame)");
    } else {
      // Regular 40-row pane: the frame is top-anchored (drawn right below
      // the boot text), so the footer line sits OUTSIDE the last
      // promptScanLineCount visible rows — the rendered window misses it
      // (documented, same top-anchoring class as the working spinner in a
      // tall regular pane); the raw footer-line match above is the positive
      // proof, and Daintree's raw path sees the footer (line-terminated
      // stream).
      assert.equal(detectCompletion(screen.lines, det).isCompletion, false, "rendered window misses the top-anchored footer in a tall regular pane (documented)");
      console.log(`info: ${name} — live footer line is at rendered row ${screen.lines.findIndex((l) => l.startsWith("↑"))} of ${screen.lines.length}; Daintree's window covers the last ${det.promptScanLineCount ?? 6} rows`);
    }
  });

  test(`fixture ${name}: no false working before the prompt and after quit`, () => {
    // Pre-prompt: no turn has started — no 512-byte boundary up to the
    // composer echo may read as working, and the boot/idle screen doesn't.
    for (let off = 512; off < meta.marks.composerEcho; off += 512) {
      assert.equal(detectWorking(raw.slice(0, off), det).matchTier, "none", `no working pre-prompt at byte ${off}`);
    }
    assert.equal(detectWorkingFromLines(screenAt(raw, meta, meta.marks.composerEcho).lines, det).matchTier, "none", "boot/idle screen is not working");
    // Post-quit: the rendered screen never reads working again.
    for (const at of [meta.marks.quitTitle, raw.length]) {
      assert.equal(detectWorkingFromLines(screenAt(raw, meta, at).lines, det).matchTier, "none", `rendered screen post-quit is not working (${at})`);
    }
    // Raw path at EOF: the post-quit region adds enough newline-terminated
    // lines (verified per fixture) that the stale spinner leaves the
    // last-N-raw-lines window.
    assert.equal(detectWorking(raw, det).matchTier, "none", "raw path: no working at EOF");
    if (!isRegular) {
      // Fullscreen: 33+ newlines after the last spinner line → also clean at
      // the quit boundary.
      assert.equal(detectWorking(raw.slice(0, meta.marks.quitTitle), det).matchTier, "none", "raw path: no working at the quit boundary");
    } else {
      // Regular: only 8 newlines separate the stale spinner from the quit
      // boundary, so the last-N-raw-lines window STILL contains it. This is
      // the documented case where the raw path lags the rendered screen —
      // exactly why Daintree's visible-rows path (plus its busy TTL) is the
      // reliable working signal.
      assert.equal(detectWorking(raw.slice(0, meta.marks.quitTitle), det).matchTier, "primary", "raw path still reads the stale spinner at the quit boundary (documented lag)");
    }
  });

  test(`fixture ${name}: the content session produces a resume hint on /quit`, () => {
    // The round-1 no-credential fixtures proved the hint is absent for an
    // EMPTY session; the live capture proves it for a session WITH model
    // content: 'To resume this session:' + a 'pi --session …' command line
    // carrying the recorded session id.
    const stripped = stripAnsi(raw);
    const hintLine = stripped.split("\n").find((l) => l.trim().startsWith("pi --session"));
    assert.ok(hintLine, "a 'pi --session …' hint line is printed on /quit");
    assert.ok(hintLine.includes(meta.sessionId), "the hint carries the recorded session id");
    assert.ok(hintLine.includes("--session-dir /tmp/pi-live-sess"), "the hint carries the (redacted) isolated session dir");
  });
}

test("fixture live-fullscreen-12040: the tool-execution screen is captured", () => {
  const { raw, meta } = loadFixture("live-fullscreen-12040");
  const stripped = stripAnsi(raw);
  assert.ok(stripped.includes("$ sleep 20; echo done"), "the tool command line is in the stream");
  assert.ok(stripped.includes("Took 20.0s"), "the tool timing line is in the stream");
  const screen = screenAt(raw, meta, meta.marks.toolDone + 12);
  const text = screen.lines.join("\n");
  assert.ok(text.includes("$ sleep 20; echo done"), "tool command on the rendered screen");
  assert.ok(text.includes("Took 20.0s"), "tool result on the rendered screen");
});

test("fixture live-fullscreen-12040: the mid-turn Esc cancellation is captured", () => {
  const { raw, meta } = loadFixture("live-fullscreen-12040");
  // Esc was sent at t=32s: the bash tool ('sleep 20') had finished, the
  // turn's final response was still generating — the turn was in flight.
  assert.ok(raw.startsWith(meta.marks.cancelPhrase, meta.marks.cancel), "mark lands on the abort text");
  // The abort redraw settles by the time the post-turn frame (footer) is
  // drawn: the settled rendered screen still shows 'Operation aborted' and
  // reads no working state.
  const screen = screenAt(raw, meta, meta.marks.completionFooter + 40);
  assert.ok(screen.lines.join("\n").includes("Operation aborted"), "'Operation aborted' is on the settled rendered screen");
  assert.equal(detectWorkingFromLines(screen.lines, det).matchTier, "none", "no working state after the abort (rendered window)");
});

// ---------------------------------------------------------------------------
// Manifest invariants proven by the fixtures
// ---------------------------------------------------------------------------
test("plugin.json resume.sessionIdPattern is declared exactly where the fixtures show a hint", () => {
  // Daintree's registry contract (agentRegistry.ts, AgentSessionIdResumeBase):
  // omit sessionIdPattern when no fixture shows a resume hint to match. Round
  // 2's live fixtures contain sessions WITH model content, and Pi 1.11.0
  // prints a hint on /quit for such a session — so the manifest MUST declare
  // a pattern now, and this assertion is the red-first check that forces it.
  // The hint line starts with 'pi --session' (default-session-dir form:
  // 'pi --session <id>'; the isolated-capture form adds a --session-dir
  // token first).
  const all = [...FIXTURES, ...LIVE_FIXTURES].map((n) => stripAnsi(loadFixture(n).raw));
  const hintSeen = all.some((text) => /(^|\n)pi --session/.test(text));
  assert.equal(
    Boolean(agent.resume?.sessionIdPattern),
    hintSeen,
    `fixtures show a resume hint: ${hintSeen}; manifest declares sessionIdPattern: ${Boolean(agent.resume?.sessionIdPattern)}`
  );
  assert.equal(agent.resume?.resumeLatestArgs?.[0], "--continue", "resume-latest (--continue) stays available");
});

test("the declared resume.sessionIdPattern extracts the session id from BOTH hint forms, Daintree's way (gd, group 1)", () => {
  // Daintree's matcher (sessionIdCapture.ts, develop
  // b4c6f5a12975afa5efa7f7bc380ee2428fafa476) compiles the plugin pattern
  // with new RegExp(pattern, "gd") and takes capture group 1 of the first
  // plausible match. The declared pattern must work on BOTH hint shapes:
  //   - the captured hint VERBATIM: 'pi --session-dir <dir> --session <id>'
  //     (both live captures pinned an isolated session dir), and
  //   - the plain production form: 'pi --session <id>' (default session
  //     dir — how Daintree launches pi, plugin.json command).
  // The old pattern 'pi --session (\\S+)' did not match the captured form
  // at all ('pi --session-dir …' has no space after '--session'); this test
  // is red for any pattern that misses either form.
  const pattern = agent.resume?.sessionIdPattern;
  assert.ok(pattern, "sessionIdPattern is declared");
  const matcher = daintreeSessionIdMatcher(pattern);
  assert.ok(matcher, "the declared pattern compiles the way Daintree does (new RegExp(pattern, 'gd'))");
  for (const name of LIVE_FIXTURES) {
    const { raw, meta } = loadFixture(name);
    // Ground truth from the stripped stream itself (not only the metadata):
    const hintLine = stripAnsi(raw).split("\n").find((l) => l.trim().startsWith("pi --session"));
    assert.ok(hintLine, "a 'pi --session …' hint line is printed on /quit");
    const clean = hintLine.trim();
    const captured = clean; // 'pi --session-dir <dir> --session <id>'
    const plain = captured.replace(/\s--session-dir \S+/, ""); // 'pi --session <id>'
    assert.match(plain, /^pi --session \S+$/, `plain form is 'pi --session <id>' (got ${JSON.stringify(plain)})`);
    assert.equal(matcher(captured), meta.sessionId, `${name}: the captured hint (with --session-dir) yields exactly the recorded session id`);
    assert.equal(matcher(plain), meta.sessionId, `${name}: the plain hint (default session dir) yields exactly the recorded session id`);
    // Lookalike that must NOT match: '--sessionid' is not '--session', and
    // the 'pi' inside the session-dir path is not a hint start.
    const lookalike = captured.replace("--session ", "--sessionid ");
    assert.notEqual(lookalike, captured, "the lookalike differs from the real hint");
    assert.equal(matcher(lookalike), null, `lookalike ${JSON.stringify(lookalike)} must not match`);
    // Pi single-quotes a session dir that holds a space; the id must still
    // be found (synthetic: no capture used such a dir).
    const quoted = captured.replace(/--session-dir \S+/, "--session-dir '/tmp/pi sessions'");
    assert.notEqual(quoted, captured, "the quoted-dir form differs from the captured hint");
    assert.equal(matcher(quoted), meta.sessionId, `${name}: a quoted session dir with a space yields the recorded session id`);
  }
});

test("plugin.json detection block is the conservative contract", () => {
  assert.equal(det.scanLineCount, 10);
  assert.ok(Array.isArray(det.primaryPatterns) && det.primaryPatterns.length > 0, "primaryPatterns present (fixture-proven: live working screen)");
  assert.ok(Array.isArray(det.bootCompletePatterns) && det.bootCompletePatterns.length > 0, "bootCompletePatterns present (fixture-proven)");
  assert.ok(Array.isArray(det.promptPatterns) && det.promptPatterns.length > 0, "promptPatterns present (fixture-proven)");
  assert.ok(Array.isArray(det.completionPatterns) && det.completionPatterns.length > 0, "completionPatterns present (fixture-proven: live token/cost footer)");
});

test("plugin.json detection values are pinned (a change must be deliberate)", () => {
  // Each boot pattern by name: deleting or rewording one fails here even
  // though the aggregate checks would still pass on the other.
  assert.deepEqual(det.bootCompletePatterns, ["Press ctrl\\+o to show full startup help", "Pi can explain its own features"]);
  assert.equal(det.promptConfidence, 0.7, "promptConfidence");
  assert.equal(det.completionConfidence, 0.85, "completionConfidence");
  assert.deepEqual(det.promptPatterns, ["^\\s*\\d+(?:\\.\\d+)?%/\\S+"], "promptPatterns, anchored at line start");
  assert.equal(agent.resume?.sessionIdPattern, "pi(?: --session-dir (?:'[^']*'|\\S+))? --session (\\S+)", "sessionIdPattern");
  // Anchoring matters: prose that merely contains a context figure is not a prompt.
  assert.equal(detectPrompt(["usage was 12%/262k today"], det, null).isPrompt, false, "unanchored context figure is not a prompt");
});

test("primaryPatterns: every status word of the second pattern reads as working", () => {
  // Only 'Retrying' has a captured screen; the other words come from Pi's
  // own status lines and are pinned here so that dropping one fails.
  for (const word of ["Retrying (1/3) in 4s...", "Compacting context...", "Auto-compacting...", "Summarizing..."]) {
    const line = "⠙ " + word;
    assert.equal(detectWorking(line, det).matchTier, "primary", `raw path: ${JSON.stringify(line)}`);
    assert.equal(detectWorkingFromLines([line], det).matchTier, "primary", `lines path: ${JSON.stringify(line)}`);
  }
});

test("documented gaps of promptPatterns, recorded on the live captures", () => {
  for (const name of LIVE_FIXTURES) {
    const { raw, meta } = loadFixture(name);
    const text = stripAnsi(raw);
    // 1. The post-turn row starts with '↑' (token/cost footer): promptPatterns
    //    do not read it as a prompt; completionPatterns cover that row.
    const footer = text.split("\n").find((l) => l.trim().startsWith("↑"));
    assert.ok(footer, `${name}: footer line present`);
    assert.equal(detectPrompt([footer.trim()], det, null).isPrompt, false, `${name}: the post-turn row is not a prompt match`);
    // 2. The 'N%/…' context row is also drawn while Pi is working, so a
    //    prompt match alone does not mean idle; Daintree must weigh it
    //    against the working patterns.
    // marks are offsets into the raw stream: slice raw first, then strip.
    // Fullscreen redraws the footer more than once, so cut the window at the
    // FIRST '↑' footer row: no footer text can supply the match.
    const turn = stripAnsi(raw.slice(meta.marks.workingStart, meta.marks.completionFooter));
    const firstFooter = turn.indexOf("↑");
    const during = firstFooter >= 0 ? turn.slice(0, firstFooter) : turn;
    assert.ok(!during.includes("↑"), `${name}: the turn window holds no footer row`);
    assert.ok(/\d+(?:\.\d+)?%\/\S+/.test(during), `${name}: an 'N%/…' context row is drawn during the turn`);
  }
});

// ---------------------------------------------------------------------------
// Negative controls: text that only looks like a status line
// ---------------------------------------------------------------------------
test("negative controls: model output resembling status lines does not read as working", () => {
  const notWorking = [
    "The agent shows a braille spinner then the word Working while thinking.",
    "Retrying (1/3) in 4s... (escape to cancel)",
    "Compacting context... (escape to cancel)",
    "Working directory is clean",
    "Press ctrl+o to show full startup help and loaded resources.",
  ];
  for (const text of notWorking) {
    assert.equal(detectWorking(text, det).matchTier, "none", `must not read as working: ${JSON.stringify(text)}`);
    assert.equal(detectWorkingFromLines([text], det).matchTier, "none", `lines path must not read as working: ${JSON.stringify(text)}`);
  }
});

test("negative controls: the real status-line shape still matches (documented false-positive boundary)", () => {
  // A model that re-quotes the literal status line inside the last
  // scanLineCount lines reads as working. Inherent to line-based detection
  // (Daintree's universal patterns share the property); recorded, not hidden.
  assert.equal(detectWorking("⠹ Working", det).matchTier, "primary");
  assert.equal(detectWorking("⠋ Retrying (1/3) in 4s... (escape to cancel)", det).matchTier, "primary");
});

test("negative controls: prompt and boot patterns match only their real shapes", () => {
  assert.ok(detectPrompt(["0.0%/0 (auto)"], det, null).isPrompt, "context line is a prompt");
  assert.equal(detectPrompt(["Working directory is clean"], det, null).isPrompt, false, "prose is not a prompt");
  assert.ok(isBootComplete(["Press ctrl+o to show full startup help and loaded resources."], det), "real startup line is boot-complete");
  assert.equal(isBootComplete(["The docs say press ctrl+o sometimes."], det), false, "prose is not boot-complete");
});

// ---------------------------------------------------------------------------
// NOT RUN — reported as skipped by node --test, never as passed
// ---------------------------------------------------------------------------
test("NOT RUN: Daintree runtime replay (ActivityMonitor, @xterm/headless grid)", {
  skip:
    "NOT RUN: replaying the fixtures through Daintree's own AgentPatternDetector/" +
    "ActivityMonitor and @xterm/headless rendering needs a Daintree checkout " +
    `with node_modules (this suite was written against ${DTAINTREE_PIN}). This suite ` +
    "validates the ported rules only; the grid path above uses a " +
    "minimal PTY emulator, not @xterm/headless.",
});

test("NOT RUN: the default-session-dir hint form is derived, not directly captured", {
  skip:
    "NOT RUN: both live captures pinned an isolated session dir (per-run flag, " +
    "to keep sessions out of the real agent directory), so the captured hint " +
    "carries a '--session-dir <dir>' token. The production hint form " +
    "'pi --session <id>' (default session dir, how Daintree launches pi) is " +
    "derived from the captured hint by removing that token; the " +
    "sessionIdPattern test above proves the declared pattern extracts the " +
    "session id from BOTH the captured and the derived form. Capturing the " +
    "default-dir hint directly would require a session in the real agent " +
    "directory, which the capture rules forbid.",
});

// ---------------------------------------------------------------------------
// The pi-editor input reader. Daintree 0.55 ships it for Pi
// (shared/config/inputLineReaders.ts at daintreehq/daintree v0.55.0) and reads
// it in shared/utils/terminalInputLine.ts (editorBox, readEditorBox). The rule
// and the reading are ported here so the real Pi captures can be read the way
// Daintree reads them; both are pinned, so an upstream change has to be a
// deliberate update. The grid is the minimal emulator above, not Daintree's
// serialized @xterm/headless buffer (see the NOT RUN runtime replay).
// ---------------------------------------------------------------------------
const INPUT_LINE_READERS_V055 = ["pi-editor"];
const MAX_BOX_ROWS = 40;

// buildInputLineReader: the rule a declared reader stands for; none for no reader.
function inputLineRule(inputLine) {
  if (inputLine?.reader === "pi-editor") return { frame: "editor", borderPattern: "^─{3,}\\s*$" };
  return undefined;
}

// editorBox + readEditorBox: the rows between the lowest edge and the nearest
// edge above it, where an edge matches the border and is drawn in a colour or
// dim throughout; they count only when untinted, with plain cells and exactly
// one inverse cell (Pi's drawn cursor). Typed when any cell is visible, empty
// when the box is one row opening with the cursor, unknown otherwise.
function readInputLine(term, rule) {
  if (rule === undefined) return { state: "unknown", text: "" };
  const border = trustedPattern(rule.borderPattern, "u");
  const lines = term.lines();
  const cells = term.cells();
  const blankCell = (c) => c.char.trim() === "";
  const isEdge = (i) => border.test(lines[i]) && cells[i].every((c) => blankCell(c) || c.fg !== "" || c.dim);
  for (let bottom = cells.length - 1; bottom > 0; bottom--) {
    if (!isEdge(bottom)) continue;
    for (let top = bottom - 1; top >= 0 && bottom - top - 1 <= MAX_BOX_ROWS; top--) {
      if (!isEdge(top)) continue;
      if (top === bottom - 1) return { state: "unknown", text: "" };
      const box = cells.slice(top + 1, bottom);
      if (box.some((row) => row.some((c) => c.bg !== ""))) return { state: "unknown", text: "" };
      const all = box.flat();
      if (all.filter((c) => c.inverse).length !== 1) return { state: "unknown", text: "" };
      if (all.some((c) => !blankCell(c) && (c.fg !== "" || c.dim))) return { state: "unknown", text: "" };
      if (all.some((c) => !blankCell(c))) {
        return { state: "typed", text: box.map((row) => row.map((c) => c.char).join("").trimEnd()).join("\n").trim() };
      }
      if (box.length === 1 && box[0][0].inverse) return { state: "empty", text: "" };
      return { state: "unknown", text: "" };
    }
    return { state: "unknown", text: "" };
  }
  return { state: "unknown", text: "" };
}

function inputLineAt(raw, meta, offset, rule) {
  const term = makeTerminal(meta.terminal.rows, meta.terminal.cols);
  term.feed(raw.slice(0, offset));
  return readInputLine(term, rule);
}

const piEditorRule = inputLineRule(agent.inputLine);

test("plugin.json declares the pi-editor input reader that Daintree 0.55 ships", () => {
  assert.deepEqual(agent.inputLine, { reader: "pi-editor" });
  assert.ok(INPUT_LINE_READERS_V055.includes(agent.inputLine.reader));
  assert.equal(manifest.engines.daintree, ">=0.55.0", "the reader needs Daintree 0.55");
});

test("fixture regular-12040: the declared reader follows a real typed draft: empty, then typed 'hi', then empty once Ctrl-C clears it", () => {
  // The capture types "hi" without Enter and clears it with Ctrl-C before it
  // sends anything; errorStart marks the error after the later "hi" + Enter.
  const { raw, meta } = loadFixture("regular-12040");
  const seen = [];
  // Read only between escape sequences: a cut inside one would print its
  // parameters as text, which no real screen shows.
  for (let off = 0; off <= meta.marks.errorStart; off++) {
    if (raw[off] !== "\x1b") continue;
    const r = inputLineAt(raw, meta, off, piEditorRule);
    const label = r.state === "typed" ? `typed:${r.text}` : r.state;
    if (r.state !== "unknown" && seen[seen.length - 1] !== label) seen.push(label);
  }
  const firstTyped = seen.indexOf("typed:hi");
  assert.ok(firstTyped > 0 && seen[firstTyped - 1] === "empty", `readings in order: ${JSON.stringify(seen)}`);
  assert.ok(seen.slice(firstTyped + 1).includes("empty"), `empty again once cleared: ${JSON.stringify(seen)}`);
  assert.ok(seen.every((x) => x === "empty" || x.startsWith("typed:")), `readings: ${JSON.stringify(seen)}`);
});

test("fixture live-regular-12040: the declared reader reads the editor empty after the reply", () => {
  const { raw, meta } = loadFixture("live-regular-12040");
  const m = meta.marks;
  const r = inputLineAt(raw, meta, m.completionFooter + m.completionFooterPhrase.length, piEditorRule);
  assert.deepEqual(r, { state: "empty", text: "" });
});

test("fixture drafts-regular-12040: a long wrapping draft and a two-line draft read as typed, never empty, while on screen, and empty once Ctrl-C has cleared them", () => {
  // A real Pi 1.11.0 capture: a made-up line typed without Enter that wraps
  // over several rows, cleared with Ctrl-C; then two made-up lines joined by
  // Ctrl-J (Pi's newline key), cleared with Ctrl-C; Ctrl-D exits.
  // Daintree reads its terminal buffer whenever it asks, also in the middle of
  // a synchronized update (ESC[?2026h ... ESC[?2026l), so this reads the screen
  // at every escape-sequence boundary, not only where a frame ends.
  const { raw, meta } = loadFixture("drafts-regular-12040");
  const flat = (t) => t.replace(/\s+/g, " ").trim();
  const reads = [];
  for (let off = 0; off <= raw.length; off++) {
    if (off < raw.length && raw[off] !== "\x1b") continue;
    reads.push({ off, ...inputLineAt(raw, meta, off, piEditorRule) });
  }
  const show = (list) => JSON.stringify(list.map((r) => (r.state === "typed" ? `typed(${r.text.length})` : r.state)));
  const checkDraft = (whole, label, after) => {
    const full = reads.findIndex((r) => r.off > after && r.state === "typed" && whole(r.text));
    assert.ok(full >= 0, `the whole ${label} reads as typed`);
    // From the first typed reading of this draft to the whole draft, every reading is typed.
    let first = full;
    while (first > 0 && reads[first - 1].state === "typed") first--;
    // Until Ctrl-C's redraw starts (the next synchronized update), the whole draft stays typed.
    const clearStart = raw.indexOf("\x1b[?2026h", reads[full].off);
    const clearEnd = raw.indexOf("\x1b[?2026l", clearStart);
    assert.ok(clearStart > 0 && clearEnd > clearStart, `a redraw follows the ${label}`);
    const shown = reads.filter((r) => r.off >= reads[first].off && r.off <= clearStart);
    assert.ok(shown.every((r) => r.state === "typed"), `no empty reading while the ${label} is shown: ${show(shown)}`);
    assert.ok(shown.filter((r) => r.off >= reads[full].off).every((r) => whole(r.text)), `the ${label} stays whole until the redraw: ${show(shown)}`);
    // Once Ctrl-C's redraw has finished, the editor reads empty.
    const settled = reads.find((r) => r.off >= clearEnd);
    assert.equal(settled?.state, "empty", `empty once the ${label} is cleared`);
    return clearEnd;
  };
  const afterLong = checkDraft((t) => flat(t) === meta.drafts.long && t.split("\n").length >= 3, "long draft over three or more rows", 0);
  checkDraft((t) => t === meta.drafts.lines.join("\n"), "two-line draft", afterLong);
});

test("without the inputLine declaration the same screens read unknown", () => {
  const { raw, meta } = loadFixture("live-regular-12040");
  const m = meta.marks;
  assert.equal(inputLineRule(undefined), undefined);
  const r = inputLineAt(raw, meta, m.completionFooter + m.completionFooterPhrase.length, inputLineRule(undefined));
  assert.equal(r.state, "unknown");
});

// ---------------------------------------------------------------------------
// Round 4: Pi 1.12.0 next to a Pi 1.11.0 control, both captured in one run of
// the hand-started pi-capture workflow on a GitHub-hosted Linux runner
// (util-linux script(1)). No credentials, made-up text, Enter never pressed,
// so no turn ever starts: these check boot, prompt, no false working state,
// and the pi-editor reader, on both versions under the same system.
// ---------------------------------------------------------------------------
const LINUX_FIXTURES = ["1120", "1110"].flatMap((v) =>
  ["regular", "fullscreen", "drafts-regular"].map((k) => `linux-${v}-${k}-12040`)
);

// Readings of the pi-editor reader at every escape-sequence boundary.
function readerReadings(raw, meta) {
  const reads = [];
  for (let off = 0; off <= raw.length; off++) {
    if (off < raw.length && raw[off] !== "\x1b") continue;
    reads.push({ off, ...inputLineAt(raw, meta, off, piEditorRule) });
  }
  return reads;
}

for (const name of LINUX_FIXTURES) {
  const { raw, meta } = loadFixture(name);
  const idle = meta.marks.idle;

  test(`fixture ${name}: metadata and content are sound`, () => {
    assert.ok(["1.12.0", "1.11.0"].includes(meta.piVersion));
    assert.equal(meta.platform, "linux");
    assert.deepEqual(meta.terminal, { cols: 120, rows: 40 });
    assert.equal(meta.modelCalls, 0);
    assert.equal(meta.enterPressed, false);
    assert.ok(stripAnsi(raw).includes(`v${meta.piVersion}`), "the version banner is in the stream");
    assert.ok(!raw.includes("/Users/"), "no macOS home path");
    assert.ok(!/Script (started|done) on/.test(raw), "the script(1) header and footer are removed");
    assert.ok(idle > 0 && idle < raw.length);
    assert.ok(!phraseMatches(stripAnsi(raw), "No API key found"), "nothing was submitted");
  });

  test(`fixture ${name}: every bootCompletePattern matches the real startup`, () => {
    const bootRaw = stripAnsi(raw.slice(0, idle));
    for (const p of det.bootCompletePatterns) {
      assert.ok(trustedPattern(p, "im").test(bootRaw), `bootCompletePattern ${JSON.stringify(p)} matches the raw startup stream`);
    }
    assert.ok(isBootComplete(screenAt(raw, meta, idle).lines, det), "boot complete on the rendered startup screen");
  });

  test(`fixture ${name}: promptPatterns match the rendered idle context row, and detectPrompt reads a prompt`, () => {
    const rows = screenAt(raw, meta, idle).lines;
    const promptPatterns = compilePatterns(det.promptPatterns);
    assert.ok(rows.some((line) => promptPatterns.some((re) => { re.lastIndex = 0; return re.test(line); })), "promptPatterns match the idle screen");
    const contextRow = rows.findIndex((l) => /^\s*\d+(?:\.\d+)?%\/\S+/.test(stripAnsi(l)));
    assert.ok(contextRow >= 0, "the idle screen holds the 'N%/…' context row");
    assert.equal(detectPrompt(rows.slice(0, contextRow + 1), det, null).isPrompt, true);
  });

  test(`fixture ${name}: no working state at any chunk boundary or on the rendered screens, and no completion`, () => {
    const boundaries = new Set([idle, raw.length]);
    for (let off = 512; off < raw.length; off += 512) boundaries.add(off);
    for (let off = raw.indexOf("\n"); off !== -1; off = raw.indexOf("\n", off + 1)) boundaries.add(off + 1);
    for (const b of [...boundaries].sort((x, y) => x - y)) {
      const result = detectWorking(raw.slice(0, b), det);
      assert.equal(result.isWorking, false, `false working state at byte ${b}: ${JSON.stringify(result)}`);
    }
    for (const at of [idle, raw.length]) {
      assert.equal(detectWorkingFromLines(screenAt(raw, meta, at).lines, det).matchTier, "none");
    }
    for (const line of raw.split("\n")) assert.equal(detectCompletion([line], det).isCompletion, false);
  });
}

for (const v of ["1120", "1110"]) {
  test(`fixture linux-${v}-regular-12040: the reader reads empty, then typed 'hi', then empty once Ctrl-C clears it`, () => {
    // The second "hi" arrives in one write with its Ctrl-C (Enter is never
    // pressed in this capture), so Pi may never draw it; one cycle is required.
    const { raw, meta } = loadFixture(`linux-${v}-regular-12040`);
    const seen = [];
    for (const r of readerReadings(raw, meta)) {
      const label = r.state === "typed" ? `typed:${r.text}` : r.state;
      if (r.state !== "unknown" && seen[seen.length - 1] !== label) seen.push(label);
    }
    // Typing redraws can pass through partial text ("h"); none may read empty while "hi" is shown.
    const compact = seen.filter((x) => x === "empty" || x === "typed:hi");
    const collapsed = compact.filter((x, i) => i === 0 || compact[i - 1] !== x);
    assert.deepEqual(collapsed.slice(0, 3), ["empty", "typed:hi", "empty"], `readings: ${JSON.stringify(seen)}`);
    assert.ok(seen.every((x) => x === "empty" || x.startsWith("typed:")), `readings: ${JSON.stringify(seen)}`);
  });

  test(`fixture linux-${v}-drafts-regular-12040: a long wrapping draft and a two-line draft read as typed, never empty, while on screen`, () => {
    const { raw, meta } = loadFixture(`linux-${v}-drafts-regular-12040`);
    const flat = (t) => t.replace(/\s+/g, " ").trim();
    const reads = readerReadings(raw, meta);
    const show = (list) => JSON.stringify(list.map((r) => (r.state === "typed" ? `typed(${r.text.length})` : r.state)));
    const checkDraft = (whole, label, after) => {
      const full = reads.findIndex((r) => r.off > after && r.state === "typed" && whole(r.text));
      assert.ok(full >= 0, `the whole ${label} reads as typed`);
      let first = full;
      while (first > 0 && reads[first - 1].state === "typed") first--;
      const clearStart = raw.indexOf("\x1b[?2026h", reads[full].off);
      const clearEnd = raw.indexOf("\x1b[?2026l", clearStart);
      assert.ok(clearStart > 0 && clearEnd > clearStart, `a redraw follows the ${label}`);
      const shown = reads.filter((r) => r.off >= reads[first].off && r.off <= clearStart);
      assert.ok(shown.every((r) => r.state === "typed"), `no empty reading while the ${label} is shown: ${show(shown)}`);
      assert.ok(shown.filter((r) => r.off >= reads[full].off).every((r) => whole(r.text)), `the ${label} stays whole until the redraw: ${show(shown)}`);
      assert.equal(reads.find((r) => r.off >= clearEnd)?.state, "empty", `empty once the ${label} is cleared`);
      return clearEnd;
    };
    const afterLong = checkDraft((t) => flat(t) === meta.drafts.long && t.split("\n").length >= 3, "long draft over three or more rows", 0);
    checkDraft((t) => t === meta.drafts.lines.join("\n"), "two-line draft", afterLong);
  });
}
