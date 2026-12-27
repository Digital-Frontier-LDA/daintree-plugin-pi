// Pane restore and Pi's own choice of session.
//
// Daintree assigns every new Pi pane a session id at launch
// (`assignSessionIdArgs`) and, on restart, restore or wake, relaunches the
// pane with the resume args and that id. This file ports the part of Pi's
// startup that turns those flags into a session (Pi 1.12.0, identical in
// 1.11.0: packages/coding-agent/src/main.ts createSessionManager and
// resolveSessionPath, core/session-manager.ts findById and _persist) and feeds
// it the plugin's own resume args, so a restore that would end the pane fails
// here. It proves our copy of Pi's rule; the real Pi is checked by captures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(ROOT, "plugin.json"), "utf8"));
const agent = manifest.contributes.agents.find((a) => a.id === "pi");

const fill = (args, id) => args.map((a) => a.replace("{sessionId}", id));

// Pi's session store, reduced to what the choice reads. A session has a file
// only once it holds a user or assistant message (_persist writes nothing
// before that), so a session nobody typed in is simply not in the store.
// Each file: { id, cwd, path }.
function piChoosesSession(argv, { cwd, files }) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const session = opt("--session");
  const sessionId = opt("--session-id");
  if (sessionId !== undefined && (session !== undefined || argv.includes("--continue") || argv.includes("--resume"))) {
    return { outcome: "exit", message: "--session-id cannot be combined with --session, --continue or --resume" };
  }
  const local = files.filter((f) => f.cwd === cwd);
  if (session !== undefined) {
    // resolveSessionPath: a path is opened as is; then an exact local id, a
    // local prefix, a global exact id or prefix (which asks to fork).
    if (session.includes("/") || session.endsWith(".jsonl")) {
      const f = files.find((x) => x.path === session);
      return f ? { outcome: "open", file: f } : { outcome: "exit", message: "cannot open the file" };
    }
    const exactLocal = local.find((f) => f.id === session) ?? local.find((f) => f.id.startsWith(session));
    if (exactLocal) return { outcome: "open", file: exactLocal };
    const global = files.find((f) => f.id === session) ?? files.find((f) => f.id.startsWith(session));
    if (global) return { outcome: "asks-to-fork", file: global };
    return { outcome: "exit", message: `No session found matching '${session}'` };
  }
  if (sessionId !== undefined) {
    // createSessionManager: the current folder's session with the id, or a new one.
    const existing = local.find((f) => f.id === sessionId);
    return existing ? { outcome: "open", file: existing } : { outcome: "create", id: sessionId };
  }
  return { outcome: "create" };
}

const ID = "0b9c5a7e-3d1f-4c2a-9e8b-7f6a5d4c3b2a";
const PANE = "/work/repo";
const restore = (id) => fill(agent.resume.args, id);
const assign = (id) => fill(agent.resume.assignSessionIdArgs, id);

test("the port: --session with an id that has no file ends Pi, --session-id opens or creates", () => {
  assert.deepEqual(piChoosesSession(["--session", ID], { cwd: PANE, files: [] }).outcome, "exit");
  assert.deepEqual(piChoosesSession(["--session-id", ID], { cwd: PANE, files: [] }), { outcome: "create", id: ID });
  const f = { id: ID, cwd: PANE, path: "/s/a.jsonl" };
  assert.equal(piChoosesSession(["--session-id", ID], { cwd: PANE, files: [f] }).file, f);
  assert.equal(piChoosesSession(["--session-id", ID, "--continue"], { cwd: PANE, files: [] }).outcome, "exit");
});

test("resume reopens with the same args that assign (Daintree: assignmentReopensSession)", () => {
  assert.deepEqual(agent.resume.assignSessionIdArgs, ["--session-id", "{sessionId}"]);
  assert.deepEqual(agent.resume.args, agent.resume.assignSessionIdArgs);
});

test("a restored pane nobody typed in comes back as an empty conversation, not a dead pane", () => {
  // Launched with --session-id, closed before the first message: Pi wrote no file.
  assert.equal(piChoosesSession(assign(ID), { cwd: PANE, files: [] }).outcome, "create");
  const r = piChoosesSession(restore(ID), { cwd: PANE, files: [] });
  assert.deepEqual(r, { outcome: "create", id: ID });
});

test("a restored pane that was used reopens its own conversation", () => {
  const mine = { id: ID, cwd: PANE, path: "/s/pane.jsonl" };
  const other = { id: "1c2d3e4f-0000-4000-8000-000000000001", cwd: PANE, path: "/s/other.jsonl" };
  const r = piChoosesSession(restore(ID), { cwd: PANE, files: [other, mine] });
  assert.equal(r.outcome, "open");
  assert.equal(r.file, mine);
});

test("a conversation under another folder: restore asks nothing and starts empty; its file still opens by path", () => {
  const old = { id: ID, cwd: "/work/old-place", path: "/s/old.jsonl" };
  const r = piChoosesSession(restore(ID), { cwd: PANE, files: [old] });
  assert.deepEqual(r, { outcome: "create", id: ID }, "no fork question on an unattended restore");
  // After one message in the new empty conversation, the same id has a file in
  // the pane's folder, and the id alone opens that one: only the path is safe.
  const fresh = { id: ID, cwd: PANE, path: "/s/fresh.jsonl" };
  assert.equal(piChoosesSession(["--session", ID], { cwd: PANE, files: [old, fresh] }).file, fresh);
  assert.equal(piChoosesSession(["--session", old.path], { cwd: PANE, files: [old, fresh] }).file, old);
});
