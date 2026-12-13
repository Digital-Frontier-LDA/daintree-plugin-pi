// test/compat.test.mjs
//
// Compatibility tests for Digital-Frontier-LDA/daintree-plugin-pi.
//
// The 0.2.0 plugin adds the `inputLine: { reader: 'pi-editor' }` agent option
// (daintreehq/daintree#18491) and raises engines.daintree to >=0.55.0. These
// tests pin that against the two committed upstream schema snapshots:
//
//   test/fixtures/plugin.schema.pr18491.json  0.55.0-era schema: declares
//                                             inputLine, accepts the 0.2.0
//                                             manifest with 0 errors.
//   test/fixtures/plugin.schema.v0.54.0.json  v0.54.0 safety ceiling: strict
//                                             agent objects with no inputLine,
//                                             so 0.2.0 is rejected specifically
//                                             on "inputLine" while the 0.1.0
//                                             baseline stays fully valid.
//
// Pure Node builtins (node:test, node:assert/strict, node:fs, node:path,
// node:url). No external dependencies, no machine-specific paths: every path
// is derived from this file's own location.
//
// Run: node --test test/compat.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(testDir);

const PLUGIN_NAME = 'digitalfrontier.pi';
const DENTR_ARTIFACT = 'digitalfrontier.pi-0.2.0.dntr';

// The two upstream schema snapshots, committed inside the repo.
const SCHEMA_PATHS = {
  pr18491: path.join(root, 'test', 'fixtures', 'plugin.schema.pr18491.json'),
  v0540: path.join(root, 'test', 'fixtures', 'plugin.schema.v0.54.0.json'),
};

// Where the plugin manifest may live; the first candidate that exists wins
// (a parsed candidate that looks like this plugin's manifest is preferred).
const MANIFEST_CANDIDATES = [
  path.join(root, 'plugin.manifest.json'),
  path.join(root, 'plugin.json'),
  path.join(root, 'daintree.manifest.json'),
  path.join(root, 'daintree.plugin.json'),
  path.join(root, 'daintree-plugin.json'),
  path.join(root, 'manifest.json'),
  path.join(root, '.daintree', 'plugin.json'),
  path.join(root, '.daintree', 'manifest.json'),
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadManifest() {
  const found = [];
  for (const file of MANIFEST_CANDIDATES) {
    if (!fs.existsSync(file)) continue;
    try {
      found.push({ file, doc: JSON.parse(fs.readFileSync(file, 'utf8')) });
    } catch {
      // Not valid JSON: not the manifest.
    }
  }
  assert.ok(
    found.length > 0,
    `no plugin manifest found under ${root}; tried:\n  ${MANIFEST_CANDIDATES.map((f) => path.relative(root, f)).join('\n  ')}`,
  );
  const preferred = found.find(
    ({ doc }) => doc && (doc.name === PLUGIN_NAME || doc.contributes),
  );
  const pick = preferred ?? found[0];
  return { file: pick.file, doc: pick.doc, relative: path.relative(root, pick.file) };
}

const manifestInfo = loadManifest();
const manifest = manifestInfo.doc;
const pkg = readJson(path.join(root, 'package.json'));

// The single agent entry that declares inputLine (the 0.2.0 addition).
const agents = Array.isArray(manifest.contributes?.agents) ? manifest.contributes.agents : [];
const inputLineAgents = agents.filter((a) => a && typeof a === 'object' && 'inputLine' in a);
const piAgent = inputLineAgents[0] ?? null;

// The cfa84e0 baseline, derived as specified: 0.2.0 minus the inputLine
// option, with its own version and engines floor.
function deriveV010(doc) {
  const v010 = JSON.parse(JSON.stringify(doc));
  v010.version = '0.1.0';
  v010.engines = { ...(v010.engines ?? {}), daintree: '>=0.50.0' };
  for (const a of v010.contributes?.agents ?? []) {
    if (a && typeof a === 'object' && 'inputLine' in a) delete a.inputLine;
  }
  return v010;
}

const manifestV010 = deriveV010(manifest);

function loadSchema(label) {
  const file = SCHEMA_PATHS[label];
  assert.ok(fs.existsSync(file), `schema fixture missing (${label}): ${path.relative(root, file)}`);
  return readJson(file);
}

// Every inputLine.properties.reader.enum array declared anywhere in a schema.
function collectReaderEnums(schema) {
  const enums = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'inputLine' &&
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        value.properties &&
        typeof value.properties === 'object' &&
        value.properties.reader &&
        Array.isArray(value.properties.reader.enum)
      ) {
        enums.push(value.properties.reader.enum);
      }
      walk(value);
    }
  };
  walk(schema);
  return enums;
}

function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function typeMatches(value, type) {
  switch (type) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    default:
      return true; // unknown type name: no constraint
  }
}

function sameValue(a, b) {
  try {
    assert.deepEqual(a, b);
    return true;
  } catch {
    return false;
  }
}

// A deliberately small JSON-Schema checker: enough to validate a plugin
// manifest against the committed upstream snapshots. Handles allOf/anyOf/
// oneOf, type, enum, const, and for objects properties / required /
// additionalProperties (boolean or schema) / patternProperties; for arrays,
// items (schema or tuple). Returns [] when the instance is valid, otherwise
// one message per violation, each prefixed with its location
// (`$`, `$.contributes/agents[0]`, ...).
export function keyErrors(instance, schema, at = '$') {
  const errors = [];
  if (schema === true || schema === undefined || schema === null || typeof schema !== 'object') {
    return errors; // no constraint (boolean-true, absent, or non-object keyword bag we do not model)
  }
  if (schema === false) {
    return [`${at}: schema is false (nothing is allowed)`];
  }

  // Composition keywords.
  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) errors.push(...keyErrors(instance, branch, at));
  }
  if (Array.isArray(schema.anyOf)) {
    const branchErrors = schema.anyOf.map((branch) => keyErrors(instance, branch, at));
    if (!branchErrors.some((e) => e.length === 0)) {
      const closest = branchErrors.reduce((a, b) => (b.length < a.length ? b : a));
      errors.push(`${at}: matches no anyOf branch; closest branch: ${closest.join('; ') || '(unknown)'}`);
      errors.push(...closest);
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const branchErrors = schema.oneOf.map((branch) => keyErrors(instance, branch, at));
    const matching = branchErrors.filter((e) => e.length === 0).length;
    if (matching === 0) {
      const closest = branchErrors.reduce((a, b) => (b.length < a.length ? b : a));
      errors.push(`${at}: matches no oneOf branch; closest branch: ${closest.join('; ') || '(unknown)'}`);
      errors.push(...closest);
    } else if (matching > 1) {
      errors.push(`${at}: matches ${matching} oneOf branches (expected exactly 1)`);
    }
  }

  // Type.
  if (typeof schema.type === 'string' && !typeMatches(instance, schema.type)) {
    errors.push(`${at}: expected type ${schema.type}, got ${typeName(instance)}`);
  } else if (Array.isArray(schema.type) && !schema.type.some((t) => typeMatches(instance, t))) {
    errors.push(`${at}: expected one of [${schema.type.join(', ')}], got ${typeName(instance)}`);
  }

  // Enum / const.
  if (Array.isArray(schema.enum) && !schema.enum.some((v) => sameValue(v, instance))) {
    errors.push(
      `${at}: value ${JSON.stringify(instance)} not in enum [${schema.enum.map((v) => JSON.stringify(v)).join(', ')}]`,
    );
  }
  if ('const' in schema && !sameValue(schema.const, instance)) {
    errors.push(`${at}: value ${JSON.stringify(instance)} does not equal const ${JSON.stringify(schema.const)}`);
  }

  // Object keywords.
  if (instance !== null && typeof instance === 'object' && !Array.isArray(instance)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in instance)) errors.push(`${at}: missing required property "${key}"`);
      }
    }
    const properties = schema.properties ?? {};
    for (const [key, sub] of Object.entries(properties)) {
      if (key in instance) errors.push(...keyErrors(instance[key], sub, `${at}/${key}`));
    }
    if (schema.additionalProperties !== undefined) {
      const declared = new Set(Object.keys(properties));
      const patterns = Object.keys(schema.patternProperties ?? {});
      for (const key of Object.keys(instance)) {
        if (declared.has(key)) continue;
        if (patterns.some((p) => new RegExp(p).test(key))) continue;
        if (schema.additionalProperties === false) {
          errors.push(`${at}: unknown property "${key}"`);
        } else if (schema.additionalProperties !== null && typeof schema.additionalProperties === 'object') {
          errors.push(...keyErrors(instance[key], schema.additionalProperties, `${at}/${key}`));
        }
      }
    }
  }

  // Array keywords.
  if (Array.isArray(instance) && schema.items !== undefined && schema.items !== false) {
    if (Array.isArray(schema.items)) {
      instance.forEach((item, i) => {
        if (i < schema.items.length) errors.push(...keyErrors(item, schema.items[i], `${at}[${i}]`));
      });
    } else {
      instance.forEach((item, i) => {
        errors.push(...keyErrors(item, schema.items, `${at}[${i}]`));
      });
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------

test('0.2.0 manifest: name, version, inputLine reader, engines and packaging', () => {
  assert.equal(manifest.name, PLUGIN_NAME);
  assert.equal(manifest.version, '0.2.0');
  assert.equal(pkg.version, '0.2.0');
  assert.equal(manifest.version, pkg.version, 'manifest.version must equal package.json version');
  assert.equal(manifest.engines?.daintree, '>=0.55.0');

  assert.equal(
    inputLineAgents.length,
    1,
    `exactly one agent entry must declare inputLine (found ${inputLineAgents.length})`,
  );
  assert.deepEqual(piAgent.inputLine, { reader: 'pi-editor' });

  for (const script of ['package:fallback', 'install:plugin']) {
    const cmd = pkg.scripts?.[script];
    assert.equal(typeof cmd, 'string', `package.json scripts.${script} must be a string`);
    assert.ok(
      cmd.includes(DENTR_ARTIFACT),
      `scripts.${script} must reference ${DENTR_ARTIFACT}: ${cmd}`,
    );
  }
});

test('0.2.0 manifest: referenced assets and both schema fixtures exist', () => {
  const assertAsset = (rel) => {
    const abs = path.join(root, rel);
    assert.ok(fs.existsSync(abs), `referenced asset missing: ${rel}`);
    assert.ok(fs.statSync(abs).isFile(), `referenced asset is not a regular file: ${rel}`);
  };

  assertAsset('icons/pi.svg');
  assertAsset('skills/operating-pi.md');

  const skills = manifest.contributes?.skills;
  assert.ok(
    Array.isArray(skills) && skills.length > 0,
    'manifest.contributes.skills must be a non-empty array',
  );
  for (const skill of skills) {
    assert.equal(typeof skill.path, 'string', 'every contributes.skills[] entry needs a string path');
    assert.ok(skill.path.length > 0, 'contributes.skills[].path must not be empty');
    assertAsset(skill.path);
  }

  assert.ok(piAgent, 'the inputLine agent entry must exist');
  assert.equal(typeof piAgent.iconId, 'string', 'agent.iconId must be a string');
  assert.ok(piAgent.iconId.length > 0, 'agent.iconId must not be empty');
  const iconCandidates = [
    path.join(root, 'icons', `${piAgent.iconId}.svg`),
    path.join(root, 'icons', piAgent.iconId),
    path.join(root, piAgent.iconId),
  ];
  assert.ok(
    iconCandidates.some((p) => fs.existsSync(p)),
    `no icon file resolves for agent.iconId "${piAgent.iconId}" (tried ${iconCandidates
      .map((p) => path.relative(root, p))
      .join(', ')})`,
  );

  for (const [label, file] of Object.entries(SCHEMA_PATHS)) {
    assert.ok(
      fs.existsSync(file) && fs.statSync(file).isFile(),
      `schema fixture missing (${label}): ${path.relative(root, file)}`,
    );
  }
});

test('0.1.0 baseline: agent entry differs from 0.2.0 by exactly one key (inputLine)', () => {
  assert.ok(piAgent, 'the inputLine agent entry must exist');
  assert.equal(manifestV010.version, '0.1.0');
  assert.equal(manifestV010.engines?.daintree, '>=0.50.0');

  const idx = agents.indexOf(piAgent);
  const baselineAgent = manifestV010.contributes.agents[idx];
  assert.ok(
    baselineAgent && !('inputLine' in baselineAgent),
    'derived 0.1.0 agent entry must have no inputLine',
  );

  const onlyInV020 = Object.keys(piAgent).filter((k) => !(k in baselineAgent));
  const onlyInV010 = Object.keys(baselineAgent).filter((k) => !(k in piAgent));
  assert.deepEqual(onlyInV020, ['inputLine'], 'the 0.2.0 agent entry must add exactly inputLine');
  assert.deepEqual(onlyInV010, [], 'the 0.1.0 agent entry must have no extra keys');
  for (const key of Object.keys(baselineAgent)) {
    assert.deepEqual(
      baselineAgent[key],
      piAgent[key],
      `agent key "${key}" must be identical in 0.1.0 and 0.2.0`,
    );
  }
});

test('#18491 schema: strict agent objects, pi-editor in the reader enum, 0 errors on 0.2.0', () => {
  const schema = loadSchema('pr18491');
  const items = schema.properties?.contributes?.properties?.agents?.items;
  assert.ok(items && typeof items === 'object', '#18491 schema must define contributes.agents.items');
  assert.equal(
    items.additionalProperties,
    false,
    '#18491 contributes.agents.items must be strict (additionalProperties: false)',
  );

  const readerEnums = collectReaderEnums(schema);
  assert.ok(
    readerEnums.length > 0,
    '#18491 schema must declare inputLine.properties.reader.enum',
  );
  for (const enumValues of readerEnums) {
    assert.ok(
      enumValues.includes('pi-editor'),
      `#18491 inputLine reader enum must include 'pi-editor', got ${JSON.stringify(enumValues)}`,
    );
  }

  const errors = keyErrors(manifest, schema, '$');
  assert.deepEqual(
    errors,
    [],
    `manifest ${manifestInfo.relative} must validate against the #18491 schema with 0 errors, got: ${JSON.stringify(errors, null, 2)}`,
  );
});

test('v0.54.0 schema: strict agent objects, no inputLine, 0.2.0 rejected specifically on "inputLine"', () => {
  const schema = loadSchema('v0540');
  const items = schema.properties?.contributes?.properties?.agents?.items;
  assert.ok(items && typeof items === 'object', 'v0.54.0 schema must define contributes.agents.items');
  assert.equal(
    items.additionalProperties,
    false,
    'v0.54.0 contributes.agents.items must be strict (additionalProperties: false)',
  );
  assert.ok(
    !('inputLine' in (items.properties ?? {})),
    'v0.54.0 schema must not declare inputLine on the agent entry',
  );

  const errors = keyErrors(manifest, schema, '$');
  assert.ok(errors.length > 0, 'v0.54.0 must reject the 0.2.0 manifest');
  assert.ok(
    errors.some((e) => e.includes('"inputLine"')),
    `the rejection must name "inputLine", got: ${JSON.stringify(errors, null, 2)}`,
  );
  assert.ok(
    errors.every((e) => e.includes('inputLine')),
    `0.2.0 must be rejected specifically on "inputLine" (the 0.1.0 baseline passes clean), got: ${JSON.stringify(errors, null, 2)}`,
  );
});

test('v0.54.0 schema: 0.1.0 baseline stays fully valid (0 errors)', () => {
  const schema = loadSchema('v0540');
  const errors = keyErrors(manifestV010, schema, '$');
  assert.deepEqual(
    errors,
    [],
    `the 0.1.0 manifest must validate against the v0.54.0 schema with 0 errors, got: ${JSON.stringify(errors, null, 2)}`,
  );
});

test('keyErrors handles anyOf/oneOf, arrays/items, properties, required and additionalProperties:false', () => {
  // Objects: properties + required + additionalProperties:false.
  const objSchema = {
    type: 'object',
    required: ['a'],
    properties: {
      a: { type: 'string' },
      b: { type: 'integer' },
    },
    additionalProperties: false,
  };
  assert.deepEqual(keyErrors({ a: 'x', b: 1 }, objSchema, '$'), []);
  assert.deepEqual(keyErrors({}, objSchema, '$'), ['$: missing required property "a"']);
  const unknown = keyErrors({ a: 'x', z: 3 }, objSchema, '$');
  assert.equal(unknown.length, 1);
  assert.ok(unknown[0].includes('"z"'), `unknown-property error must name the key: ${unknown[0]}`);
  const wrongTypes = keyErrors({ a: 4, b: 'nope' }, objSchema, '$');
  assert.equal(wrongTypes.length, 2);
  assert.ok(wrongTypes.every((e) => e.includes('type')), JSON.stringify(wrongTypes));

  // Arrays: items schema applied per element, with per-item locations.
  const arrSchema = {
    type: 'array',
    items: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string', enum: ['x', 'y'] } },
      additionalProperties: false,
    },
  };
  assert.deepEqual(keyErrors([{ id: 'x' }, { id: 'y' }], arrSchema, '$'), []);
  const arrErrors = keyErrors([{ id: 'x' }, { id: 'z' }], arrSchema, '$');
  assert.ok(
    arrErrors.some((e) => e.startsWith('$[1]')),
    `per-item location expected, got: ${JSON.stringify(arrErrors)}`,
  );

  // anyOf: valid when any one branch matches.
  const anySchema = {
    anyOf: [{ type: 'string' }, { type: 'object', properties: { n: { type: 'number' } } }],
  };
  assert.deepEqual(keyErrors('hello', anySchema, '$'), []);
  assert.deepEqual(keyErrors({ n: 1 }, anySchema, '$'), []);
  const anyErrors = keyErrors(42, anySchema, '$');
  assert.ok(
    anyErrors.some((e) => e.includes('anyOf')),
    `anyOf failure expected, got: ${JSON.stringify(anyErrors)}`,
  );

  // oneOf: exactly one branch may match.
  const oneSchema = { oneOf: [{ const: 1 }, { const: 2 }] };
  assert.deepEqual(keyErrors(1, oneSchema, '$'), []);
  const noneMatch = keyErrors(3, oneSchema, '$');
  assert.ok(noneMatch.some((e) => e.includes('oneOf')), JSON.stringify(noneMatch));
  const twoMatch = keyErrors(1, { oneOf: [{ const: 1 }, { type: 'number' }] }, '$');
  assert.ok(twoMatch.some((e) => e.includes('oneOf')), JSON.stringify(twoMatch));
});
