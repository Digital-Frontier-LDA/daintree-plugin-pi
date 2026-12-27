// Pane restore on a real Pi 1.12.0, recorded by the pi-capture workflow on a
// throwaway runner with a made-up local model (fixtures/pi/linux-1120-sessions).
// Each recording holds the exact command it ran and its exit code. These tests
// replay the plugin's own restore arguments against those recordings: an
// untouched pane must start, a used pane must show its first message again,
// and the old conversation of a pane whose folder changed must open by its
// file path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../fixtures/pi/linux-1120-sessions/', import.meta.url);
const read = (f) => readFileSync(new URL(f, DIR), 'latin1');
const plain = (s) => s.replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const IDS = { untouched: '0a1b2c3d-0000-4000-8000-00000000000a', used: '0a1b2c3d-0000-4000-8000-00000000000b' };
const USED_TEXT = 'a made up first message about paper boats';
const OLD_TEXT = 'an old made up message about lighthouses';
const NEW_TEXT = 'one new made up message about kites';

function recording(f) {
  const raw = read(f);
  const cmd = raw.match(/exec pi --tui-mode regular (.*?)" <not executed/);
  const rc = raw.match(/COMMAND_EXIT_CODE="(\d+)"/);
  assert.ok(cmd && rc, f + ': command or exit code missing');
  return { file: f, args: cmd[1], exit: Number(rc[1]), text: plain(raw) };
}
const recordings = readdirSync(DIR).filter((f) => f.endsWith('.raw')).map(recording);

function resumeArgs() {
  const pj = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
  let found;
  (function walk(o) {
    if (!o || typeof o !== 'object' || found) return;
    if (o.resume && Array.isArray(o.resume.args)) { found = o.resume.args; return; }
    Object.values(o).forEach(walk);
  })(pj);
  assert.ok(found, 'plugin.json has no resume args');
  return found;
}
const restoreWith = (id) => {
  const want = resumeArgs().map((a) => a.replace('{sessionId}', id)).join(' ');
  const r = recordings.find((x) => /-restore-/.test(x.file) && x.args === want);
  assert.ok(r, 'no recording ran the plugin restore command: ' + want);
  return r;
};

test('every check of the capture passed, and only the made-up server was asked', () => {
  const sum = read('summary.txt');
  assert.equal((sum.match(/^PASS /gm) || []).length, 14);
  assert.doesNotMatch(sum, /^FAIL /m);
  assert.equal(read('server.log').trim(), 'listening\nchat\nchat\nchat');
});

test('the plugin restore command starts an untouched pane (no session file yet)', () => {
  const r = restoreWith(IDS.untouched);
  assert.equal(r.exit, 0, r.file + ' exited ' + r.exit);
  assert.doesNotMatch(r.text, /No session found/);
});

test('the plugin restore command reopens a used pane with its first message', () => {
  const r = restoreWith(IDS.used);
  assert.equal(r.exit, 0);
  assert.match(r.text, new RegExp(USED_TEXT));
});

test('control: the old restore command ends an untouched pane', () => {
  const r = recordings.find((x) => x.file === 'untouched-restore-old.raw');
  assert.equal(r.exit, 1);
  assert.match(r.text, /No session found matching/);
});

test('the way back: after one message in the new pane, the old conversation opens by its path, not by the id', () => {
  const byId = recordings.find((x) => x.file === 'other-id-alone.raw');
  const byPath = recordings.find((x) => x.file === 'other-by-path.raw');
  assert.match(byPath.args, /^--session \S+\.jsonl$/);
  assert.equal(byPath.exit, 0);
  assert.match(byPath.text, new RegExp(OLD_TEXT));
  assert.doesNotMatch(byId.text, new RegExp(OLD_TEXT));
  assert.match(byId.text, new RegExp(NEW_TEXT));
});
