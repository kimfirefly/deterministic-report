import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { renderFromFile } from '../render-report.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('../render-report.mjs', import.meta.url));
const FIXTURE_PATH = fileURLToPath(new URL('../examples/team-report.json', import.meta.url));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deterministic-report-test-'));
after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function runCli(args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [SCRIPT_PATH, ...args],
      { encoding: 'buffer', cwd: tmpRoot, ...options },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({ code: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('two subprocess runs in different TZ and cwd produce byte-identical files and hashes', async () => {
  const workA = fs.mkdtempSync(path.join(tmpRoot, 'run-a-'));
  const workB = fs.mkdtempSync(path.join(tmpRoot, 'run-b-'));
  const outA = path.join(workA, 'report.md');
  const outB = path.join(workB, 'report.md');

  const r1 = await runCli(['--input', FIXTURE_PATH, '--output', outA], {
    cwd: workA,
    env: { ...process.env, TZ: 'UTC', LANG: 'en_US.UTF-8' },
  });
  const r2 = await runCli(['--input', FIXTURE_PATH, '-o', outB], {
    cwd: workB,
    env: { ...process.env, TZ: 'Pacific/Kiritimati', LANG: 'C' },
  });

  assert.equal(r1.code, 0);
  assert.equal(r2.code, 0);
  assert.equal(r1.stdout.length, 0);
  assert.equal(r2.stdout.length, 0);
  assert.equal(r1.stderr.length, 0);

  const b1 = fs.readFileSync(outA);
  const b2 = fs.readFileSync(outB);
  assert.equal(Buffer.compare(b1, b2), 0);
  assert.equal(sha256Hex(b1), sha256Hex(b2));
  assert.equal(sha256Hex(b1), sha256Hex(Buffer.from(renderFromFile(FIXTURE_PATH), 'utf8')));
});

test('--stdout matches default stdout and --output file bytes', async () => {
  const defaultOut = await runCli([FIXTURE_PATH]);
  const explicitStdout = await runCli(['--input', FIXTURE_PATH, '--stdout']);
  assert.equal(defaultOut.code, 0);
  assert.equal(explicitStdout.code, 0);
  assert.equal(Buffer.compare(defaultOut.stdout, explicitStdout.stdout), 0);

  const outFile = path.join(tmpRoot, 'stdout-equiv.md');
  const fileRun = await runCli(['--input', FIXTURE_PATH, '--output', outFile]);
  assert.equal(fileRun.code, 0);
  assert.equal(fileRun.stdout.length, 0);
  assert.equal(Buffer.compare(fs.readFileSync(outFile), explicitStdout.stdout), 0);
});

test('--help and -h exit 0 with usage on stdout and empty stderr', async () => {
  for (const flag of ['--help', '-h']) {
    const res = await runCli([flag]);
    assert.equal(res.code, 0);
    assert.equal(res.stderr.length, 0);
    assert.ok(res.stdout.toString('utf8').includes('Usage:'));
  }
});

test('argument errors exit 1 with empty stdout and non-empty stderr', async () => {
  const badArgv = [
    [],
    ['--bogus'],
    ['-o'],
    [FIXTURE_PATH, '--output'],
    [FIXTURE_PATH, '-o', 'a.md', '--output', 'b.md'],
    [FIXTURE_PATH, '--input', FIXTURE_PATH],
    [FIXTURE_PATH, FIXTURE_PATH],
    [FIXTURE_PATH, '--stdout', '--output', path.join(tmpRoot, 'conflict.md')],
    ['--help', FIXTURE_PATH],
    [path.join(tmpRoot, 'does-not-exist.json')],
    [tmpRoot],
  ];
  for (const argv of badArgv) {
    const res = await runCli(argv);
    assert.equal(res.code, 1, `expected exit 1 for ${JSON.stringify(argv)}`);
    assert.equal(res.stdout.length, 0, `expected empty stdout for ${JSON.stringify(argv)}`);
    assert.ok(res.stderr.length > 0, `expected stderr for ${JSON.stringify(argv)}`);
  }
  assert.equal(fs.existsSync(path.join(tmpRoot, 'conflict.md')), false);
});

test('invalid JSON syntax exits 1 without creating the --output file', async () => {
  const badJsonPath = path.join(tmpRoot, 'broken.json');
  fs.writeFileSync(badJsonPath, '{ "projectId": "x", ', 'utf8');
  const outPath = path.join(tmpRoot, 'should-not-exist.md');

  const res = await runCli(['--input', badJsonPath, '--output', outPath]);
  assert.equal(res.code, 1);
  assert.equal(res.stdout.length, 0);
  assert.ok(res.stderr.toString('utf8').includes('Invalid JSON'));
  assert.equal(fs.existsSync(outPath), false);
});

test('missing required field exits 1 and leaves a pre-existing output file untouched', async () => {
  const data = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  delete data.tasks[0].owner;
  const badPath = path.join(tmpRoot, 'missing-owner.json');
  fs.writeFileSync(badPath, JSON.stringify(data), 'utf8');

  const outPath = path.join(tmpRoot, 'sentinel-out.md');
  fs.writeFileSync(outPath, 'KEEP ME', 'utf8');
  const res = await runCli(['--input', badPath, '--output', outPath]);

  assert.equal(res.code, 1);
  assert.equal(res.stdout.length, 0);
  assert.ok(res.stderr.toString('utf8').includes('tasks[0].owner'));
  assert.equal(fs.readFileSync(outPath, 'utf8'), 'KEEP ME');
});

test('non-UTF-8 input bytes exit 1 with empty stdout and stderr mentioning UTF-8', async () => {
  const binPath = path.join(tmpRoot, 'non-utf8.json');
  fs.writeFileSync(binPath, Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]));
  const res = await runCli([binPath, '--stdout']);
  assert.equal(res.code, 1);
  assert.equal(res.stdout.length, 0);
  assert.ok(res.stderr.toString('utf8').includes('UTF-8'));
});

test('nonexistent output parent directory fails per contract; pre-created directory succeeds', async () => {
  const missingDirOut = path.join(tmpRoot, 'no-such-dir', 'nested', 'report.md');
  const failRes = await runCli([FIXTURE_PATH, '--output', missingDirOut]);
  assert.equal(failRes.code, 1);
  assert.equal(failRes.stdout.length, 0);
  assert.ok(failRes.stderr.toString('utf8').includes('Cannot write output file'));
  assert.equal(fs.existsSync(missingDirOut), false);

  const existingDir = path.join(tmpRoot, 'created-dir');
  fs.mkdirSync(existingDir, { recursive: true });
  const goodOut = path.join(existingDir, 'report.md');
  const okRes = await runCli([FIXTURE_PATH, '--output', goodOut]);
  assert.equal(okRes.code, 0);
  assert.equal(okRes.stdout.length, 0);
  assert.ok(fs.readFileSync(goodOut).includes(Buffer.from('# Team Report: demo-workflow-2026')));
});
