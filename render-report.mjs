#!/usr/bin/env node
import fs from 'node:fs';
import crypto from 'node:crypto';
import process from 'node:process';
import { TextDecoder } from 'node:util';
import { fileURLToPath } from 'node:url';

export const RESULTS = Object.freeze(['PASS', 'FAIL', 'SKIP']);
export const GENERATOR_NAME = 'render-report.mjs';

const USAGE = [
  'Usage:',
  `  node ${GENERATOR_NAME} <input.json>`,
  `  node ${GENERATOR_NAME} --input <input.json> [--output <out.md> | --stdout]`,
  `  node ${GENERATOR_NAME} --help`,
  '',
  'Options:',
  '  -i, --input <path>    Input JSON file path (alternative to positional argument)',
  '  -o, --output <path>   Write Markdown report to this file (stdout stays empty)',
  '      --stdout          Write Markdown report to stdout (default when --output is omitted)',
  '  -h, --help            Print this help message and exit 0 (must be used alone)',
  '',
  'Notes:',
  '  Input must be UTF-8 JSON (an optional UTF-8 BOM is ignored for parsing).',
  '  Output is UTF-8 without BOM and uses LF line endings. Identical input bytes yield identical output bytes.',
  '  Parent directories of --output are not created automatically.',
].join('\n');

export class ReportError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'ReportError';
    this.showUsage = Boolean(options && options.showUsage);
  }
}

function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function fieldPath(base, key) {
  return base === '' ? key : `${base}.${key}`;
}

function cmpCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalizeValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const out = {};
  for (const key of Object.keys(value).sort(cmpCodeUnits)) {
    out[key] = canonicalizeValue(value[key]);
  }
  return out;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

function parseArgs(argv) {
  let inputFlag = null;
  let positionalInput = null;
  let outPath = null;
  let stdoutFlag = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      throw new ReportError('Option --help/-h must be used alone', { showUsage: true });
    } else if (arg === '-i' || arg === '--input') {
      if (inputFlag !== null) {
        throw new ReportError('Option --input may only be specified once', { showUsage: true });
      }
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('-')) {
        throw new ReportError(`Option ${arg} requires a file path value`, { showUsage: true });
      }
      inputFlag = next;
      i += 1;
    } else if (arg === '-o' || arg === '--output') {
      if (outPath !== null) {
        throw new ReportError('Option --output may only be specified once', { showUsage: true });
      }
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('-')) {
        throw new ReportError(`Option ${arg} requires a file path value`, { showUsage: true });
      }
      outPath = next;
      i += 1;
    } else if (arg === '--stdout') {
      if (stdoutFlag) {
        throw new ReportError('Option --stdout may only be specified once', { showUsage: true });
      }
      stdoutFlag = true;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new ReportError(`Unknown option ${JSON.stringify(arg)}`, { showUsage: true });
    } else if (positionalInput === null) {
      positionalInput = arg;
    } else {
      throw new ReportError(
        `Only one input file is allowed (unexpected extra argument ${JSON.stringify(arg)})`,
        { showUsage: true },
      );
    }
  }

  if (inputFlag !== null && positionalInput !== null) {
    throw new ReportError('Provide the input file either positionally or via --input, not both', {
      showUsage: true,
    });
  }
  const inputPath = inputFlag !== null ? inputFlag : positionalInput;
  if (inputPath === null || inputPath === '') {
    throw new ReportError('Missing input JSON path (positional <input.json> or --input <path>)', {
      showUsage: true,
    });
  }
  if (stdoutFlag && outPath !== null) {
    throw new ReportError('Options --stdout and --output are mutually exclusive', { showUsage: true });
  }
  return { inputPath, outPath };
}

function readInputBytes(inputPath) {
  let stat;
  try {
    stat = fs.statSync(inputPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new ReportError(`Input file does not exist: ${inputPath}`);
    }
    throw new ReportError(
      `Cannot access input file: ${inputPath} (${err && err.code ? err.code : err.message})`,
    );
  }
  if (!stat.isFile()) {
    throw new ReportError(`Input path is not a regular file: ${inputPath}`);
  }
  try {
    return fs.readFileSync(inputPath);
  } catch (err) {
    throw new ReportError(
      `Cannot read input file: ${inputPath} (${err && err.code ? err.code : err.message})`,
    );
  }
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ReportError('Input is not valid UTF-8 text');
  }
}

function parseJsonBytes(bytes) {
  let text = decodeUtf8(bytes);
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ReportError(`Invalid JSON: ${err.message}`);
  }
}

function reqString(obj, key, base) {
  const p = fieldPath(base, key);
  if (!hasOwn(obj, key)) {
    throw new ReportError(`Missing required field: ${p} (expected non-empty string)`);
  }
  const v = obj[key];
  if (typeof v !== 'string') {
    throw new ReportError(`Field ${p} must be a string, got ${typeName(v)}`);
  }
  if (v.trim() === '') {
    throw new ReportError(`Field ${p} must not be empty or whitespace-only`);
  }
  return v;
}

function reqArray(obj, key, base) {
  const p = fieldPath(base, key);
  if (!hasOwn(obj, key)) {
    throw new ReportError(`Missing required field: ${p} (expected array)`);
  }
  const v = obj[key];
  if (!Array.isArray(v)) {
    throw new ReportError(`Field ${p} must be an array, got ${typeName(v)}`);
  }
  return v;
}

function reqStringArray(obj, key, base) {
  const p = fieldPath(base, key);
  const arr = reqArray(obj, key, base);
  arr.forEach((item, i) => {
    const ip = `${p}[${i}]`;
    if (typeof item !== 'string') {
      throw new ReportError(`Field ${ip} must be a string, got ${typeName(item)}`);
    }
    if (item.trim() === '') {
      throw new ReportError(`Field ${ip} must not be empty or whitespace-only`);
    }
  });
  return arr.slice();
}

function reqInteger(obj, key, base) {
  const p = fieldPath(base, key);
  if (!hasOwn(obj, key)) {
    throw new ReportError(`Missing required field: ${p} (expected integer number)`);
  }
  const v = obj[key];
  if (typeof v !== 'number') {
    throw new ReportError(`Field ${p} must be a number, got ${typeName(v)}`);
  }
  if (!Number.isFinite(v) || !Number.isInteger(v)) {
    throw new ReportError(`Field ${p} must be a finite integer, got ${String(v)}`);
  }
  return v;
}

export function validateInput(data) {
  if (!isPlainObject(data)) {
    throw new ReportError(`Root input must be an object, got ${typeName(data)}`);
  }

  const projectId = reqString(data, 'projectId', '');
  const generatedAt = reqString(data, 'generatedAt', '');

  const rawAgents = reqArray(data, 'agents', '');
  const agents = rawAgents.map((item, i) => {
    const p = `agents[${i}]`;
    if (!isPlainObject(item)) {
      throw new ReportError(`Field ${p} must be an object, got ${typeName(item)}`);
    }
    return {
      name: reqString(item, 'name', p),
      role: reqString(item, 'role', p),
      status: reqString(item, 'status', p),
    };
  });

  const rawTasks = reqArray(data, 'tasks', '');
  const taskIdSeen = new Map();
  const tasks = rawTasks.map((item, i) => {
    const p = `tasks[${i}]`;
    if (!isPlainObject(item)) {
      throw new ReportError(`Field ${p} must be an object, got ${typeName(item)}`);
    }
    const task = {
      id: reqString(item, 'id', p),
      subject: reqString(item, 'subject', p),
      owner: reqString(item, 'owner', p),
      status: reqString(item, 'status', p),
      blockedBy: reqStringArray(item, 'blockedBy', p),
      revision: reqInteger(item, 'revision', p),
      writeScopes: reqStringArray(item, 'writeScopes', p),
    };
    if (taskIdSeen.has(task.id)) {
      throw new ReportError(
        `Duplicate task id: ${JSON.stringify(task.id)} (${taskIdSeen.get(task.id)} and ${p}.id)`,
      );
    }
    taskIdSeen.set(task.id, `${p}.id`);
    return task;
  });

  const rawEvents = reqArray(data, 'events', '');
  const events = rawEvents.map((item, i) => {
    const p = `events[${i}]`;
    if (!isPlainObject(item)) {
      throw new ReportError(`Field ${p} must be an object, got ${typeName(item)}`);
    }
    return {
      time: reqString(item, 'time', p),
      actor: reqString(item, 'actor', p),
      action: reqString(item, 'action', p),
      detail: reqString(item, 'detail', p),
    };
  });

  const rawChecks = reqArray(data, 'checks', '');
  const checkIdSeen = new Map();
  const checks = rawChecks.map((item, i) => {
    const p = `checks[${i}]`;
    if (!isPlainObject(item)) {
      throw new ReportError(`Field ${p} must be an object, got ${typeName(item)}`);
    }
    const id = reqString(item, 'id', p);
    const name = reqString(item, 'name', p);
    const result = reqString(item, 'result', p);
    if (!RESULTS.includes(result)) {
      throw new ReportError(
        `Invalid value for field ${p}.result: ${JSON.stringify(result)} (allowed: ${RESULTS.join(', ')})`,
      );
    }
    const evidence = reqString(item, 'evidence', p);
    if (checkIdSeen.has(id)) {
      throw new ReportError(
        `Duplicate check id: ${JSON.stringify(id)} (${checkIdSeen.get(id)} and ${p}.id)`,
      );
    }
    checkIdSeen.set(id, `${p}.id`);
    return { id, name, result, evidence };
  });

  return { projectId, generatedAt, agents, tasks, events, checks };
}

function escapeCell(value) {
  return String(value).replace(/\r\n|\r|\n/g, ' ').replace(/\|/g, '\\|');
}

function escapeInline(value) {
  return String(value).replace(/\r\n|\r|\n/g, ' ');
}

function mdTable(headers, rows) {
  const out = [];
  out.push(`| ${headers.join(' | ')} |`);
  out.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const row of rows) {
    out.push(`| ${row.map(escapeCell).join(' | ')} |`);
  }
  return out.join('\n');
}

const EVENT_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/;

export function eventTimeKey(time) {
  const m = EVENT_TIME_RE.exec(time);
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const fraction = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0').slice(0, 3));
  const tz = m[8];

  const utc = Date.UTC(year, month - 1, day, hour, minute, second, fraction);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }

  let epoch = utc;
  if (tz !== undefined && tz !== 'Z') {
    const sign = tz[0] === '+' ? 1 : -1;
    const tzHour = Number(tz.slice(1, 3));
    const tzMinute = Number(tz.slice(tz.length - 2));
    if (tzHour > 23 || tzMinute > 59) return null;
    epoch = utc - sign * (tzHour * 60 + tzMinute) * 60000;
  }
  return epoch;
}

function sortStableBy(items, compare) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const c = compare(a.item, b.item);
      return c !== 0 ? c : a.index - b.index;
    })
    .map((entry) => entry.item);
}

function sortEvents(events) {
  return events
    .map((event, index) => ({ event, index, key: eventTimeKey(event.time) }))
    .sort((a, b) => {
      const aParsed = a.key !== null;
      const bParsed = b.key !== null;
      if (aParsed && bParsed) {
        if (a.key !== b.key) return a.key - b.key;
        const c = cmpCodeUnits(a.event.time, b.event.time);
        if (c !== 0) return c;
        return a.index - b.index;
      }
      if (aParsed !== bParsed) return aParsed ? -1 : 1;
      const c = cmpCodeUnits(a.event.time, b.event.time);
      if (c !== 0) return c;
      return a.index - b.index;
    })
    .map((entry) => entry.event);
}

function renderValidated(evidence, sha256) {
  const { projectId, generatedAt } = evidence;

  const agents = sortStableBy(evidence.agents, (a, b) => cmpCodeUnits(a.name, b.name));
  const tasks = sortStableBy(evidence.tasks, (a, b) => cmpCodeUnits(a.id, b.id));
  const events = sortEvents(evidence.events);
  const checks = sortStableBy(evidence.checks, (a, b) => cmpCodeUnits(a.id, b.id));

  const statusCounts = new Map();
  for (const task of tasks) {
    statusCounts.set(task.status, (statusCounts.get(task.status) || 0) + 1);
  }
  const statusKeys = [...statusCounts.keys()].sort(cmpCodeUnits);
  const taskStatusSummary =
    statusKeys.length === 0
      ? 'none'
      : statusKeys.map((status) => `${status}: ${statusCounts.get(status)}`).join(', ');

  const checkCounts = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const check of checks) {
    checkCounts[check.result] += 1;
  }

  const lines = [];
  lines.push(`# Team Report: ${escapeInline(projectId)} (${escapeInline(generatedAt)})`);
  lines.push('');
  lines.push('## Summary');
  lines.push('');
  lines.push(`- agents: ${agents.length}`);
  lines.push(`- tasks: ${tasks.length} (${taskStatusSummary})`);
  lines.push(
    `- checks: ${checks.length} (PASS: ${checkCounts.PASS}, FAIL: ${checkCounts.FAIL}, SKIP: ${checkCounts.SKIP})`,
  );
  lines.push(`- events: ${events.length}`);
  lines.push('');
  lines.push('## Agents');
  lines.push('');
  lines.push(mdTable(['name', 'role', 'status'], agents.map((a) => [a.name, a.role, a.status])));
  lines.push('');
  lines.push('## Tasks');
  lines.push('');
  lines.push(
    mdTable(
      ['id', 'subject', 'owner', 'status', 'blockedBy', 'revision', 'writeScopes'],
      tasks.map((t) => [
        t.id,
        t.subject,
        t.owner,
        t.status,
        t.blockedBy.length === 0 ? '-' : t.blockedBy.join(', '),
        t.revision,
        t.writeScopes.length === 0 ? '-' : t.writeScopes.join(', '),
      ]),
    ),
  );
  lines.push('');
  lines.push('## Events Timeline');
  lines.push('');
  lines.push(
    mdTable(
      ['time', 'actor', 'action', 'detail'],
      events.map((e) => [e.time, e.actor, e.action, e.detail]),
    ),
  );
  lines.push('');
  lines.push('## Checks');
  lines.push('');
  lines.push(
    mdTable(
      ['id', 'name', 'result', 'evidence'],
      checks.map((c) => [c.id, c.name, c.result, c.evidence]),
    ),
  );
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(`Generated by ${GENERATOR_NAME}; input SHA-256: ${sha256}`);
  return `${lines.join('\n')}\n`;
}

function renderFromBytes(bytes) {
  const data = parseJsonBytes(bytes);
  const evidence = validateInput(data);
  return renderValidated(evidence, sha256Hex(bytes));
}

export function renderReport(input) {
  if (Buffer.isBuffer(input)) {
    return renderFromBytes(input);
  }
  if (typeof input === 'string') {
    return renderFromBytes(Buffer.from(input, 'utf8'));
  }
  if (isPlainObject(input)) {
    const evidence = validateInput(input);
    const digest = sha256Hex(Buffer.from(canonicalJson(input), 'utf8'));
    return renderValidated(evidence, digest);
  }
  throw new ReportError(
    `renderReport input must be a plain object, JSON string, or Buffer, got ${typeName(input)}`,
  );
}

export function renderFromFile(inputPath) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new ReportError('renderFromFile requires a non-empty file path string');
  }
  return renderFromBytes(readInputBytes(inputPath));
}

function writeOutput(outPath, markdown) {
  try {
    fs.writeFileSync(outPath, markdown, 'utf8');
  } catch (err) {
    throw new ReportError(
      `Cannot write output file: ${outPath} (${err && err.code ? err.code : err.message})`,
    );
  }
}

function main(argv, io) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    io.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const { inputPath, outPath } = parseArgs(argv);
  const bytes = readInputBytes(inputPath);
  const markdown = renderFromBytes(bytes);

  if (outPath !== null) {
    writeOutput(outPath, markdown);
  } else {
    io.stdout.write(markdown);
  }
  return 0;
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  try {
    process.exitCode = main(process.argv.slice(2), process);
  } catch (err) {
    if (err instanceof ReportError) {
      process.stderr.write(`[${GENERATOR_NAME}] error: ${err.message}\n`);
      if (err.showUsage) {
        process.stderr.write(`${USAGE}\n`);
      }
    } else {
      process.stderr.write(
        `[${GENERATOR_NAME}] internal error: ${err && err.stack ? err.stack : String(err)}\n`,
      );
    }
    process.exitCode = 1;
  }
}
