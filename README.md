# deterministic-report

A zero-dependency Node.js ESM tool and library that renders structured JSON evidence (agents, tasks, timeline events, and checks) into a deterministic Markdown report. Identical input bytes always produce byte-identical output across runs, working directories, locales, and timezones.

- English: this file · 中文文档: [README.zh.md](README.zh.md)
- License: [MIT](LICENSE)

## Features

- **Zero dependencies, offline only**: uses only Node.js built-in modules (`node:fs`, `node:crypto`, `node:util`, `node:url`, `node:process`). No network calls, no `node_modules`, no build step.
- **Deterministic by construction**: fixed section and column order, UTF-16 code-unit sorting (never `localeCompare`), stable sort tie-breaking, LF line endings, UTF-8 without BOM, and a fixed numeric/text format.
- **Strict schema validation**: checks required fields, types, non-empty strings, finite integer revisions, `checks[].result` enum (`PASS` / `FAIL` / `SKIP`), and unique `tasks[].id` / `checks[].id` with precise field paths such as `tasks[0].owner`.
- **Pure library API**: `renderReport` never mutates or reads the filesystem, clock, environment, or randomness; `renderFromFile` renders a file using the exact raw-byte hash shown in the report footer.

## Requirements

- Node.js **>= 18** (uses only APIs available in Node 18; tests use `node:test`, `fs.rmSync`, and `TextDecoder` with `fatal: true`).
- Verified on Windows with **Node.js v24.24.0**. No `npm install` is needed to run the tool or the tests.

## CLI usage

Run from this directory (or use the full path to `render-report.mjs` from anywhere):

```bash
# Write report to stdout (positional input path)
node render-report.mjs examples/team-report.json

# Equivalent explicit flags
node render-report.mjs --input examples/team-report.json --stdout

# Write report to a file (stdout stays completely empty)
node render-report.mjs --input examples/team-report.json --output report.md
node render-report.mjs examples/team-report.json -o report.md

# Print help and exit 0 (must be used alone)
node render-report.mjs --help
```

Options and behavior:

| Option | Meaning |
| --- | --- |
| positional `<input.json>` or `-i, --input <path>` | Input JSON file path. Provide it either positionally or with `--input`, never both. |
| `-o, --output <path>` | Write the report to this file (UTF-8, LF, no BOM). May appear once. |
| `--stdout` | Write the report to stdout. This is already the default when `--output` is omitted; passing `--stdout` together with `--output` is an error. |
| `-h, --help` | Print usage to stdout and exit 0. Must be the sole argument. |

Output and error contract:

- The entire input is read, parsed, validated, and rendered **before** anything is written.
- On any error, the process exits with code **1**, writes a message to stderr (`[render-report.mjs] error: ...`), writes **0 bytes to stdout**, and does not create or overwrite the `--output` target. Argument errors also print the usage text to stderr. The script sets `process.exitCode` instead of calling `process.exit()`, so piped stdout is never truncated.
- Parent directories of `--output` are **not** created automatically: if the parent directory does not exist, writing fails cleanly with exit code 1. Create the directory first.
- Apart from the explicit `--output` file, the renderer writes no files, temporary files, or caches.

## Library usage

`package.json` sets `"type": "module"` and exports `render-report.mjs` from the package root. You can import the file directly:

```js
import { readFileSync } from 'node:fs';
import { renderReport, renderFromFile, validateInput, ReportError } from './render-report.mjs';

// 1) From a plain JavaScript object (pure; never mutates the input)
const obj = JSON.parse(readFileSync('examples/team-report.json', 'utf8'));
const markdownFromObject = renderReport(obj);

// 2) From raw JSON bytes (Buffer or string): hashes the exact input bytes
const markdownFromBytes = renderReport(readFileSync('examples/team-report.json'));

// 3) From a file path: identical to renderReport(rawFileBytes) and to CLI output
const markdownFromFile = renderFromFile('examples/team-report.json');
```

Exports:

- `renderReport(input)`: accepts a plain object, a JSON string, or a `Buffer` containing UTF-8 JSON; returns the Markdown string synchronously. Throws `ReportError` on invalid JSON, invalid UTF-8, or schema violations.
- `renderFromFile(inputPath)`: reads a regular UTF-8 file and returns the Markdown string. Produces byte-for-byte the same string as the CLI writing that file.
- `validateInput(data)`: validates and returns a new normalized object containing only the known schema fields; throws `ReportError` on failure.
- `canonicalJson(value)`: returns JSON text with all object keys sorted by UTF-16 code units (array order preserved).
- `ReportError`: error class with `.showUsage` boolean; `RESULTS` (`['PASS', 'FAIL', 'SKIP']`), `GENERATOR_NAME`, and `eventTimeKey(time)` are also exported.

## Input JSON schema

The root value must be a JSON object. "Non-empty string" means `value.trim()` is non-empty (the original string is kept for rendering). Optional BOM bytes are stripped before `JSON.parse`; input without BOM is standard UTF-8.

| Path | Type | Required | Rule |
| --- | --- | --- | --- |
| `projectId` | string | yes | Non-empty string, shown in the H1 heading |
| `generatedAt` | string | yes | Non-empty string, shown verbatim in the H1 heading; never filled from the system clock and format is not restricted |
| `agents` | array | yes | May be `[]`; items must be objects |
| `agents[].name` | string | yes | Non-empty string; agents are sorted by this field (duplicate names allowed, stable sort) |
| `agents[].role` | string | yes | Non-empty string |
| `agents[].status` | string | yes | Non-empty string (free-form, not restricted to an enum) |
| `tasks` | array | yes | May be `[]`; items must be objects |
| `tasks[].id` | string | yes | Non-empty, **unique** among all tasks |
| `tasks[].subject` | string | yes | Non-empty string |
| `tasks[].owner` | string | yes | Non-empty string |
| `tasks[].status` | string | yes | Non-empty string (free-form; summary counts whatever statuses appear) |
| `tasks[].blockedBy` | string[] | yes | May be `[]`; every element must be a non-empty string |
| `tasks[].revision` | number | yes | Finite integer (`Number.isInteger`); `"2"`, `2.5`, and `null` are rejected |
| `tasks[].writeScopes` | string[] | yes | May be `[]`; every element must be a non-empty string |
| `events` | array | yes | May be `[]`; items must be objects |
| `events[].time` | string | yes | Non-empty string; sorted using the time rules below |
| `events[].actor` | string | yes | Non-empty string |
| `events[].action` | string | yes | Non-empty string |
| `events[].detail` | string | yes | Non-empty string |
| `checks` | array | yes | May be `[]`; items must be objects |
| `checks[].id` | string | yes | Non-empty, **unique** among all checks |
| `checks[].name` | string | yes | Non-empty string |
| `checks[].result` | string | yes | Exactly `"PASS"`, `"FAIL"`, or `"SKIP"` (case-sensitive) |
| `checks[].evidence` | string | yes | Non-empty string |

Unknown fields are **ignored for validation and body rendering** (you can attach extra metadata such as `note`), but they are part of the hashed input, so they change the footer `input SHA-256` value. Duplicate task ids or duplicate check ids are rejected. All four top-level arrays may be empty; table headers are still emitted with no data rows.

## Output format and determinism guarantees

Sections are always emitted in this order: `# Team Report: <projectId> (<generatedAt>)`, `## Summary` (four bullet counts), `## Agents`, `## Tasks`, `## Events Timeline`, `## Checks`, then `---` and a footer line `Generated by render-report.mjs; input SHA-256: <hex>`. All lines use LF (`\n`), there is no BOM, and the document ends with exactly one newline.

Sorting rules:

- Strings compare by **UTF-16 code units** (`a < b ? -1 : a > b ? 1 : 0`), never `localeCompare`, so results do not depend on locale. All sorts are **stable** (ties keep input order).
- `agents` sort by `name`; `tasks` and `checks` sort by `id`. Id sorting is pure lexicographic order: `T10` comes before `T2`, so zero-pad numeric suffixes (for example `T01`..`T10`) if you want numeric-looking order.
- `events` sort by time ascending:
  1. A `time` matching `YYYY-MM-DD[T ]HH:MM:SS[.fraction][Z|±HH:MM|±HHMM]` is converted to a UTC epoch in milliseconds. `Z` and missing timezone both mean UTC (**independent of the machine's local timezone**). Offsets such as `+08:00` or `-0500` are applied. Invalid calendar dates (like February 30) or invalid offsets are treated as unparseable.
  2. Parseable events sort by epoch ascending; equal epochs break ties by the raw `time` string code-unit order, then by input order.
  3. Unparseable `time` strings sort **after** all parseable events, ordered by their raw string code units, then by input order.

Escaping and formatting rules:

- Table cells: line breaks (`\r\n`, `\r`, `\n`) become a single space, and `|` becomes `\|`, so a cell can never break a table row.
- Heading fields (`projectId`, `generatedAt`): line breaks become a single space; other characters are left as-is.
- `blockedBy` and `writeScopes`: an empty array renders as `-`; a non-empty array joins items with `, `.
- Summary task statuses are sorted by code units and only statuses present in the input are listed (`none` when there are no tasks); check counts always list `PASS`, `FAIL`, `SKIP` including zeros.

Why output is deterministic:

- The renderer never calls `Date.now()`, `new Date()` without an input value, `Math.random()`, `crypto.randomUUID()`, network APIs, or child processes, and never embeds the current time, local timezone, cwd, or machine paths. The `generatedAt` label comes solely from input.
- `TextDecoder` and `JSON.parse` behavior, `Date.UTC` arithmetic, and integer-to-string conversion are deterministic for the same Node/ECMAScript semantics.
- **Input SHA-256 in the footer**:
  - For file/CLI output and for `renderReport` with a `Buffer` or string, the hash is computed over the **exact raw input bytes** (including BOM and whitespace). Changing formatting, key order in the file text, or a BOM changes the hash, even when the rendered body above the footer is unchanged.
  - For `renderReport(plainObject)` there are no original file bytes, so the hash is computed over `canonicalJson(input)` (UTF-8 bytes of JSON with recursively sorted object keys). That makes object-based rendering invariant to object key insertion order while still reflecting array order, unknown fields, and all values.

## Running tests

No installation step is required. Run:

```bash
npm test
# or directly:
node --test test/*.test.mjs
```

On shells that do not expand globs (such as `cmd.exe` on older Node versions), `node --test` without arguments also discovers the test files under `test/`.

Tests cover library purity, key-order and array-order behavior, sorting, escaping, UTF-8/BOM handling, schema and CLI errors, cross-process byte/hash equality (including different `TZ` and working directories), `--help`, `--stdout` vs file equivalence, nonexistent output directories, and preservation of pre-existing output files on error. Test outputs are created only in OS temporary directories and removed after the run.

## GitHub Actions CI template

A ready-to-use workflow is included at `ci/test.yml` (`permissions: contents: read`, `actions/setup-node@v4`, Node `20.x` and `22.x` matrix on `ubuntu-latest`, running `npm test`). It is kept under `ci/` so it does not trigger automatically as-is. To enable it in your GitHub repository, copy it into the workflows directory:

```bash
mkdir -p .github/workflows
cp ci/test.yml .github/workflows/test.yml
```

## Testing scope & limitations

- **What is tested and verified here**: the full automated suite was executed locally on Windows with Node.js **v24.24.0** (18 tests, all passing). The CI template targets Ubuntu with Node **20.x / 22.x** and declares Node `>=18` compatibility; those matrix jobs are provided as configuration and were not executed as part of this local verification.
- **Input types covered by tests**: UTF-8 JSON strings, Buffers, files with and without a UTF-8 BOM, plain JavaScript objects (including frozen objects), ASCII and mixed-timezone timestamp strings, unparseable timestamp strings, empty arrays, empty `blockedBy`/`writeScopes`, pipes and line breaks in text, unknown extra fields, malformed JSON, invalid UTF-8 byte sequences, non-object roots, missing/wrong-type/whitespace-only fields, non-integer revisions, invalid `result` enums, duplicate ids, CLI flag conflicts, missing input files, and directory-vs-file paths.
- **Formats and features out of scope**: only JSON input is supported (no YAML, CSV, or streaming JSON). Report section titles and column headers are fixed English strings; custom templates, custom locales, and user-defined columns are not supported. Event timestamps are parsed to **millisecond** precision (fractional digits beyond three are truncated for epoch comparison and broken ties by string comparison); years `0000`–`0099` fail the UTC calendar round-trip check in JavaScript `Date.UTC` and therefore sort as unparseable. `revision` accepts any finite `Number.isInteger` value, though integers beyond `Number.MAX_SAFE_INTEGER` (`2^53 - 1`) are subject to standard JavaScript double-precision rounding and formatting.
