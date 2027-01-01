import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  ReportError,
  validateInput,
  renderReport,
  renderFromFile,
} from '../render-report.mjs';

const FIXTURE_URL = new URL('../examples/team-report.json', import.meta.url);
const FIXTURE_PATH = fileURLToPath(FIXTURE_URL);
const MINIMAL_PATH = fileURLToPath(new URL('../examples/minimal.json', import.meta.url));

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function baseInput() {
  return {
    projectId: 'sample-project',
    generatedAt: '2026-05-20T12:00:00Z',
    agents: [{ name: 'alpha-agent', role: 'Dev', status: 'active' }],
    tasks: [
      {
        id: 'task-01',
        subject: 'Build feature',
        owner: 'alpha-agent',
        status: 'open',
        blockedBy: [],
        revision: 1,
        writeScopes: [],
      },
    ],
    events: [{ time: '2026-05-20T12:00:00Z', actor: 'alpha-agent', action: 'open', detail: 'Started' }],
    checks: [{ id: 'chk-01', name: 'lint', result: 'PASS', evidence: 'clean' }],
  };
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function reverseKeysDeep(value) {
  if (Array.isArray(value)) return value.map(reverseKeysDeep);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort().reverse()) {
      out[key] = reverseKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

function bodyOf(markdown) {
  return markdown.slice(0, markdown.lastIndexOf('\n---\n'));
}

test('renderFromFile and renderReport(Buffer) match and are pure across repeated calls', () => {
  const bytes = fs.readFileSync(FIXTURE_PATH);
  const parsed = deepFreeze(JSON.parse(bytes.toString('utf8')));
  const fromFile = renderFromFile(FIXTURE_PATH);
  const fromBytes = renderReport(bytes);
  const fromObjectA = renderReport(parsed);
  const fromObjectB = renderReport(parsed);

  assert.equal(fromFile, fromBytes);
  assert.equal(fromObjectA, fromObjectB);
  assert.ok(fromFile.endsWith('\n'));
  assert.ok(!fromFile.endsWith('\n\n'));
  assert.equal(fromFile.includes('\r'), false);
  assert.equal(fromFile.charCodeAt(0) === 0xfeff, false);
});

test('object key permutation yields identical output for object inputs', () => {
  const obj = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  const permuted = reverseKeysDeep(obj);
  assert.notDeepEqual(Object.keys(obj), Object.keys(permuted));
  assert.equal(renderReport(obj), renderReport(permuted));
});

test('permuting top-level arrays reorders nothing in the rendered body (distinct sort keys)', () => {
  const obj = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  const reversed = {
    ...obj,
    agents: obj.agents.slice().reverse(),
    tasks: obj.tasks.slice().reverse(),
    events: obj.events.slice().reverse(),
    checks: obj.checks.slice().reverse(),
  };
  assert.equal(bodyOf(renderReport(obj)), bodyOf(renderReport(reversed)));
  assert.notEqual(renderReport(obj), renderReport(reversed));
});

test('raw byte whitespace changes only the footer input hash, which matches raw byte digest', () => {
  const compact = JSON.stringify(JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')));
  const pretty = `${JSON.stringify(JSON.parse(compact), null, 4)}\n`;
  const compactBytes = Buffer.from(compact, 'utf8');
  const prettyBytes = Buffer.from(pretty, 'utf8');
  const outCompact = renderReport(compactBytes);
  const outPretty = renderReport(prettyBytes);

  assert.equal(bodyOf(outCompact), bodyOf(outPretty));
  assert.ok(outCompact.endsWith(`input SHA-256: ${sha256Hex(compactBytes)}\n`));
  assert.ok(outPretty.endsWith(`input SHA-256: ${sha256Hex(prettyBytes)}\n`));
  assert.notEqual(outCompact, outPretty);
});

test('UTF-8 BOM is ignored for parsing but included in the raw byte SHA-256', () => {
  const plain = fs.readFileSync(FIXTURE_PATH);
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), plain]);
  const out = renderReport(withBom);
  assert.equal(bodyOf(out), bodyOf(renderReport(plain)));
  assert.ok(out.endsWith(`input SHA-256: ${sha256Hex(withBom)}\n`));

  assert.throws(
    () => renderReport(Buffer.from([0x7b, 0xff, 0x7d])),
    (err) => err instanceof ReportError && /valid UTF-8/.test(err.message),
  );
});

test('summary, table rows, escaping, and empty-array formatting follow the contract', () => {
  const fixtureText = renderReport(fs.readFileSync(FIXTURE_PATH));
  assert.ok(fixtureText.startsWith('# Team Report: demo-workflow-2026 (2026-05-20T12:00:00Z)\n'));
  assert.ok(fixtureText.includes('## Summary\n'));
  assert.ok(fixtureText.includes('- agents: 3\n'));
  assert.ok(fixtureText.includes('- tasks: 5 (completed: 2, in_progress: 1, pending: 2)\n'));
  assert.ok(fixtureText.includes('- checks: 4 (PASS: 2, FAIL: 1, SKIP: 1)\n'));
  assert.ok(fixtureText.includes('- events: 5\n'));
  assert.ok(
    fixtureText.includes(
      '| T01 | Implement report renderer | alpha-agent | completed | - | 3 | src/renderer.mjs, test/renderer.test.mjs |',
    ),
  );
  assert.ok(fixtureText.includes('| T03 | Publish release notes | beta-agent | pending | T02 | 1 |'));

  const minimal = renderFromFile(MINIMAL_PATH);
  assert.ok(minimal.includes('- agents: 0\n'));
  assert.ok(minimal.includes('- tasks: 0 (none)\n'));
  assert.ok(minimal.includes('- checks: 0 (PASS: 0, FAIL: 0, SKIP: 0)\n'));
  assert.ok(minimal.includes('| name | role | status |\n| --- | --- | --- |\n\n## Tasks'));

  const special = baseInput();
  special.projectId = 'proj\nline2';
  special.generatedAt = '2026-05-20\r\n12:00';
  special.tasks[0].subject = 'Use A | B\nC';
  special.tasks[0].blockedBy = ['b-1', 'b-2'];
  special.tasks[0].writeScopes = ['src/a.mjs', 'src/b.mjs'];
  const out = renderReport(special);
  assert.ok(out.startsWith('# Team Report: proj line2 (2026-05-20 12:00)\n'));
  assert.ok(out.includes('Use A \\| B C'));
  assert.ok(out.includes('| b-1, b-2 | 1 | src/a.mjs, src/b.mjs |'));
});

test('sorting is UTF-16 code-unit order, stable, and lexicographic for ids', () => {
  const input = baseInput();
  input.agents = [
    { name: 'beta-agent', role: 'r1', status: 'active' },
    { name: 'alpha-agent', role: 'r2', status: 'active' },
    { name: 'alpha-agent', role: 'r0', status: 'active' },
  ];
  input.tasks = [
    { ...input.tasks[0], id: 'task-2', subject: 'second lexicographically' },
    { ...input.tasks[0], id: 'task-10', subject: 'first lexicographically' },
  ];
  input.checks = [
    { id: 'c-2', name: 'two', result: 'PASS', evidence: 'ok' },
    { id: 'c-1', name: 'one', result: 'SKIP', evidence: 'later' },
  ];
  const md = renderReport(input);
  const idxBeta = md.indexOf('| beta-agent | r1 |');
  const idxAlphaR2 = md.indexOf('| alpha-agent | r2 |');
  const idxAlphaR0 = md.indexOf('| alpha-agent | r0 |');
  assert.ok(idxAlphaR2 !== -1 && idxAlphaR2 < idxAlphaR0 && idxAlphaR0 < idxBeta);

  assert.ok(md.indexOf('| task-10 |') < md.indexOf('| task-2 |'));
  assert.ok(md.indexOf('| c-1 | one |') < md.indexOf('| c-2 | two |'));
});

test('event timeline sorts by UTC epoch regardless of local timezone, unparseable times last', () => {
  const input = baseInput();
  input.events = [
    { time: 'not-a-time', actor: 'a', action: 'x', detail: 'unparseable 1' },
    { time: '2026-05-20T12:00:00Z', actor: 'b', action: 'x', detail: 'z-time' },
    { time: '2026-05-20T20:00:00+08:00', actor: 'c', action: 'x', detail: 'same-epoch-tz' },
    { time: '2026-05-20T11:00:00Z', actor: 'd', action: 'x', detail: 'earlier-utc' },
    { time: '2026-05-20 10:30:00', actor: 'e', action: 'x', detail: 'no-tz-treated-as-utc' },
    { time: '2026-05-20T13:00:00+02:00', actor: 'f', action: 'x', detail: 'invalid-date-check-ok' },
    { time: 'bad-time', actor: 'g', action: 'x', detail: 'unparseable-0' },
    { time: '2026-02-30T00:00:00Z', actor: 'h', action: 'x', detail: 'impossible-date' },
  ];
  const expectedOrder = [
    '2026-05-20 10:30:00',
    '2026-05-20T11:00:00Z',
    '2026-05-20T13:00:00+02:00',
    '2026-05-20T12:00:00Z',
    '2026-05-20T20:00:00+08:00',
    '2026-02-30T00:00:00Z',
    'bad-time',
    'not-a-time',
  ];
  let prev = -1;
  for (const t of expectedOrder) {
    const idx = renderReport(input).indexOf(`| ${t} |`);
    assert.ok(idx > prev, `expected ${t} after previous event`);
    prev = idx;
  }
  const out = renderReport(input);
  assert.ok(out.indexOf('z-time') < out.indexOf('same-epoch-tz'));
});

test('unknown fields are ignored in the body but change the input digest', () => {
  const a = baseInput();
  const b = { ...baseInput(), note: 'extra metadata' };
  assert.equal(bodyOf(renderReport(a)), bodyOf(renderReport(b)));
  assert.notEqual(renderReport(a), renderReport(b));
});

test('validateInput and renderReport reject schema violations with ReportError', () => {
  const cases = [
    [null, /Root input must be an object/],
    [[], /Root input must be an object/],
    ['str', /Root input must be an object/],
  ];
  for (const [val, rx] of cases) {
    assert.throws(() => validateInput(val), (err) => err instanceof ReportError && rx.test(err.message));
  }
  assert.throws(() => renderReport(42), ReportError);
  assert.throws(() => renderReport(null), ReportError);

  const mutations = [
    [(d) => delete d.generatedAt, /Missing required field: generatedAt/],
    [(d) => { d.projectId = '   '; }, /projectId must not be empty/],
    [(d) => { d.agents = {}; }, /Field agents must be an array/],
    [(d) => { d.tasks[0].owner = 123; }, /Field tasks\[0\]\.owner must be a string/],
    [(d) => { delete d.tasks[0].writeScopes; }, /Missing required field: tasks\[0\]\.writeScopes/],
    [(d) => { d.tasks[0].revision = '2'; }, /Field tasks\[0\]\.revision must be a number/],
    [(d) => { d.tasks[0].revision = 2.5; }, /must be a finite integer/],
    [(d) => { d.tasks[0].blockedBy = ['']; }, /Field tasks\[0\]\.blockedBy\[0\] must not be empty/],
    [(d) => { d.tasks.push({ ...d.tasks[0] }); }, /Duplicate task id/],
    [(d) => { d.checks[0].result = 'WARN'; }, /allowed: PASS, FAIL, SKIP/],
    [(d) => { d.checks[0].result = 'pass'; }, /allowed: PASS, FAIL, SKIP/],
    [(d) => { d.checks.push({ ...d.checks[0] }); }, /Duplicate check id/],
  ];
  for (const [mutate, rx] of mutations) {
    const d = baseInput();
    mutate(d);
    assert.throws(() => renderReport(d), (err) => err instanceof ReportError && rx.test(err.message));
  }
});
