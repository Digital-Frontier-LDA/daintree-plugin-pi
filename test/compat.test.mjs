// Compatibility tests for digitalfrontier.pi against Daintree plugin
// manifest schema snapshots. Pure Node builtins (node:test,
// node:assert/strict) — zero external dependencies, so `npm test` works
// without `npm install`.
//
// Schema snapshots live outside the repo; the tests that need one skip
// cleanly when the file is absent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const readJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));

const manifest = readJson('plugin.json');
const pkg = readJson('package.json');
const agent = manifest.contributes.agents[0];

const SCHEMA_PATHS = {
  pr18491: '/Users/jonathanborduas/.local/state/gx0bb3-pi-inputline/schemas/plugin.schema.pr18491.json',
  v0540: '/Users/jonathanborduas/.local/state/gx0bb3-pi-inputline/schemas/plugin.schema.v0.54.0.json',
};
const schemaPresent = (key) => existsSync(SCHEMA_PATHS[key]);
const loadSchema = (key) => JSON.parse(readFileSync(SCHEMA_PATHS[key], 'utf8'));

/**
 * Structural key-permission checker (deliberately NOT a full JSON Schema
 * validator — pattern/length/enum constraints are out of scope):
 * - reports every instance key a strict (additionalProperties:false) schema
 *   does not declare, at any depth,
 * - reports missing required keys,
 * - oneOf/anyOf passes when any one branch admits the instance,
 * - array elements are checked against items.
 */
function keyErrors(instance, schema, at) {
  const errors = [];
  if (schema === true || schema === null || typeof schema !== 'object') return errors;
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    for (const branch of schema.anyOf ?? schema.oneOf) {
      if (keyErrors(instance, branch, at).length === 0) return [];
    }
    return [`${at}: no oneOf/anyOf branch admits this value`];
  }
  if (Array.isArray(instance)) {
    if (schema.items) instance.forEach((el, i) => errors.push(...keyErrors(el, schema.items, `${at}[${i}]`)));
    return errors;
  }
  if (typeof instance === 'object' && instance !== null) {
    const props = schema.properties ?? {};
    for (const key of Object.keys(instance)) {
      if (key in props) errors.push(...keyErrors(instance[key], props[key], `${at}.${key}`));
      else if (schema.additionalProperties === false)
        errors.push(`${at}: key "${key}" not permitted (additionalProperties:false)`);
    }
    for (const req of schema.required ?? [])
      if (!(req in instance)) errors.push(`${at}: missing required key "${req}"`);
  }
  return errors;
}

// The 0.1.0 manifest (commit cfa84e0) is exactly this 0.2.0 manifest minus
// the inputLine field, at the old version and engines range.
const manifestV010 = JSON.parse(JSON.stringify(manifest));
manifestV010.version = '0.1.0';
manifestV010.engines = { ...manifest.engines, daintree: '>=0.50.0' };
delete manifestV010.contributes.agents[0].inputLine;

test('0.2.0 manifest: inputLine reader, engines floor, version parity', () => {
  assert.equal(agent.inputLine?.reader, 'pi-editor');
  assert.deepEqual(agent.inputLine, { reader: 'pi-editor' });
  assert.equal(manifest.engines.daintree, '>=0.55.0');
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.version, pkg.version, 'plugin.json version must match package.json');
  assert.equal(manifest.name, 'digitalfrontier.pi');
});

test('0.2.0 manifest: referenced assets exist', () => {
  assert.ok(existsSync(path.join(root, 'icons/pi.svg')), 'icons/pi.svg missing');
  assert.ok(existsSync(path.join(root, 'skills/operating-pi.md')), 'skills/operating-pi.md missing');
  assert.ok(existsSync(path.join(root, agent.iconId)), `agent.iconId ${agent.iconId} missing`);
  for (const skill of manifest.contributes.skills) {
    assert.ok(existsSync(path.join(root, skill.path)), `skill path ${skill.path} missing`);
  }
});

test('0.1.0 manifest (cfa84e0) is the 0.2.0 manifest minus inputLine', () => {
  assert.equal(manifestV010.version, '0.1.0');
  assert.equal(manifestV010.engines.daintree, '>=0.50.0');
  assert.ok(!('inputLine' in manifestV010.contributes.agents[0]));
  assert.equal(
    Object.keys(manifest.contributes.agents[0]).length - 1,
    Object.keys(manifestV010.contributes.agents[0]).length,
    'exactly one agent key (inputLine) separates 0.2.0 from 0.1.0',
  );
});

test(
  '#18491 schema: inputLine.reader accepts "pi-editor" and the 0.2.0 manifest is fully permitted',
  { skip: schemaPresent('pr18491') ? false : `schema snapshot missing: ${SCHEMA_PATHS.pr18491}` },
  () => {
    const schema = loadSchema('pr18491');
    const agentSchema = schema.properties.contributes.properties.agents.items;
    assert.equal(agentSchema.additionalProperties, false, '#18491 agent schema must be strict');
    assert.ok(
      agentSchema.properties.inputLine?.properties.reader?.enum?.includes('pi-editor'),
      '#18491 schema must accept inputLine.reader "pi-editor"',
    );
    const errors = keyErrors(manifest, schema, '$');
    assert.deepEqual(errors, [], `0.2.0 manifest not permitted by #18491 schema:\n${errors.join('\n')}`);
  },
);

test(
  'v0.54.0 schema: strict agent schema rejects inputLine, so 0.2.0 needs >=0.55.0',
  { skip: schemaPresent('v0540') ? false : `schema snapshot missing: ${SCHEMA_PATHS.v0540}` },
  () => {
    const schema = loadSchema('v0540');
    const agentSchema = schema.properties.contributes.properties.agents.items;
    assert.equal(agentSchema.additionalProperties, false, 'v0.54.0 agent schema must be strict');
    assert.ok(
      !('inputLine' in agentSchema.properties),
      'v0.54.0 agent schema must not declare inputLine',
    );
    const errors = keyErrors(manifest, schema, '$');
    assert.ok(
      errors.some((e) => e.includes('"inputLine"')),
      `v0.54.0 schema must reject the 0.2.0 manifest on inputLine, got: ${errors.join('; ') || 'no errors (unexpected!)'}`,
    );
  },
);

test(
  'v0.54.0 schema: every key of the 0.1.0 (cfa84e0) manifest is permitted',
  { skip: schemaPresent('v0540') ? false : `schema snapshot missing: ${SCHEMA_PATHS.v0540}` },
  () => {
    const schema = loadSchema('v0540');
    const errors = keyErrors(manifestV010, schema, '$');
    assert.deepEqual(errors, [], `0.1.0 manifest not permitted by v0.54.0 schema:\n${errors.join('\n')}`);
  },
);
