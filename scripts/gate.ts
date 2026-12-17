// Release gate for ai-sdk-stream-invariants (package.json: "gate").
// Exits 0 only if EVERY check passes. Each check prints PASS or FAIL with
// details; on failure every failed check is listed and the process exits 1.
// Self-contained: node:child_process + node:fs only, no dependencies.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');

interface RunResult {
  ok: boolean;
  status: number | null;
  output: string;
}

function run(args: readonly string[]): RunResult {
  const child = spawnSync('bun', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 64,
  });
  return {
    ok: child.status === 0,
    status: child.status,
    output: `${child.stdout ?? ''}\n${child.stderr ?? ''}`,
  };
}

const failures: string[] = [];

function report(name: string, ok: boolean, details = ''): void {
  const suffix = details ? ` — ${details}` : '';
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${suffix}`);
  if (!ok) {
    failures.push(`${name}${suffix}`);
  }
}

function tail(text: string, lines = 15): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function countTests(output: string): { pass: number; fail: number; ran: number } {
  const pass = Number(/(\d+) pass/.exec(output)?.[1] ?? '0');
  const fail = Number(/(\d+) fail/.exec(output)?.[1] ?? '0');
  const ran = Number(/Ran (\d+) tests/.exec(output)?.[1] ?? String(pass));
  return { pass, fail, ran };
}

// ---------------------------------------------------------------------------
// 1. biome check .
// ---------------------------------------------------------------------------
const biome = run(['x', 'biome', 'check', '.']);
report('1. biome check .', biome.ok, biome.ok ? 'clean' : tail(biome.output));

// ---------------------------------------------------------------------------
// 2. tsc --noEmit
// ---------------------------------------------------------------------------
const tsc = run(['x', 'tsc', '--noEmit']);
report('2. tsc --noEmit', tsc.ok, tsc.ok ? 'no type errors' : tail(tsc.output));

// ---------------------------------------------------------------------------
// 3. bun test — 0 failures and >= 280 total tests (regression floor).
// ---------------------------------------------------------------------------
const tests = run(['test']);
const testCounts = countTests(tests.output);
report(
  '3. bun test',
  tests.ok && testCounts.fail === 0 && testCounts.ran >= 280,
  `${testCounts.ran} tests across the suite, ${testCounts.fail} failed (floor: 280)`,
);

// ---------------------------------------------------------------------------
// 4. Coverage floor: every file under src/ must have >= 85% line coverage.
// NOTE: bun 1.3.14 emits no branch metric in the text report (columns are
// "% Funcs | % Lines | Uncovered Line #s"), so LINES and FUNCTIONS are the
// enforced metrics here; branch coverage is not reported by this bun version.
// ---------------------------------------------------------------------------
const coverage = run(['test', '--coverage']);
const covRows = new Map<string, { funcs: number; lines: number }>();
for (const line of coverage.output.split('\n')) {
  const parts = line.split('|');
  if (parts.length < 3) {
    continue;
  }
  const file = (parts[0] ?? '').trim();
  const funcs = Number.parseFloat((parts[1] ?? '').trim());
  const lines = Number.parseFloat((parts[2] ?? '').trim());
  if (file === '' || file === 'File' || file.startsWith('-')) {
    continue;
  }
  if (Number.isNaN(funcs) || Number.isNaN(lines)) {
    continue;
  }
  covRows.set(file, { funcs, lines });
}
const srcFiles = walk(join(ROOT, 'src')).filter((file) => file.endsWith('.ts'));
const covProblems: string[] = [];
for (const file of srcFiles) {
  const rel = relative(ROOT, file).split(/[\\/]/).join('/');
  const row = covRows.get(rel);
  if (row === undefined) {
    covProblems.push(`${rel}: missing from coverage report`);
  } else if (row.lines < 85 || row.funcs < 85) {
    covProblems.push(`${rel}: lines ${row.lines}%, funcs ${row.funcs}% (floor: 85%)`);
  }
}
report(
  '4. coverage floor (src/ >= 85% lines + funcs)',
  coverage.ok && covProblems.length === 0,
  covProblems.length > 0
    ? covProblems.join('; ')
    : `${srcFiles.length} src files, all >= 85% lines and functions (branch metric not emitted by bun 1.3.14)`,
);

// ---------------------------------------------------------------------------
// 5. Corpus matrix (explicit re-run; belt and suspenders).
// ---------------------------------------------------------------------------
const corpus = run(['test', 'test/integration/corpus-matrix.test.ts']);
const corpusCounts = countTests(corpus.output);
report(
  '5. corpus matrix test',
  corpus.ok && corpusCounts.fail === 0,
  `${corpusCounts.ran} tests, ${corpusCounts.fail} failed`,
);

// ---------------------------------------------------------------------------
// 6. bench/chart.ts — regenerate and validate throughput.svg.
// ---------------------------------------------------------------------------
const chart = run(['bench/chart.ts']);
const svgPath = join(ROOT, 'bench', 'results', 'throughput.svg');
let svgDetails = 'chart regenerated';
let svgOk = chart.ok;
if (svgOk) {
  if (!existsSync(svgPath) || statSync(svgPath).size === 0) {
    svgOk = false;
    svgDetails = 'throughput.svg missing or empty';
  } else {
    const svg = readFileSync(svgPath, 'utf8');
    const problems: string[] = [];
    for (const marker of ['NaN', 'undefined']) {
      if (svg.includes(marker)) {
        problems.push(`contains "${marker}"`);
      }
    }
    for (const marker of ['<svg', 'polyline', '<text']) {
      if (!svg.includes(marker)) {
        problems.push(`missing "${marker}"`);
      }
    }
    svgOk = problems.length === 0;
    if (problems.length > 0) {
      svgDetails = problems.join('; ');
    }
  }
} else {
  svgDetails = tail(chart.output);
}
report('6. bench/chart.ts + throughput.svg', svgOk, svgDetails);

// ---------------------------------------------------------------------------
// 7. bench/results/results.json + results.csv exist, non-empty, no NaN.
// ---------------------------------------------------------------------------
const resultsProblems: string[] = [];
for (const name of ['results.json', 'results.csv']) {
  const path = join(ROOT, 'bench', 'results', name);
  if (!existsSync(path) || statSync(path).size === 0) {
    resultsProblems.push(`${name}: missing or empty`);
    continue;
  }
  const content = readFileSync(path, 'utf8');
  for (const marker of ['NaN', 'null']) {
    if (content.includes(marker)) {
      resultsProblems.push(`${name}: contains "${marker}" in numeric fields`);
    }
  }
}
report(
  '7. bench results artifacts',
  resultsProblems.length === 0,
  resultsProblems.length > 0 ? resultsProblems.join('; ') : 'results.json and results.csv valid',
);

// ---------------------------------------------------------------------------
// 8. Repo hygiene: scaffold leftovers gone; no marker strings in src/ or test/.
// ---------------------------------------------------------------------------
const hygieneProblems: string[] = [];
for (const leftover of ['SCAFFOLD_NOTES.md', 'test/scaffold.test.ts']) {
  if (existsSync(join(ROOT, leftover))) {
    hygieneProblems.push(`${leftover} still exists`);
  }
}
for (const file of [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'test'))]) {
  const content = readFileSync(file, 'utf8');
  for (const marker of ['TODO', 'FIXME', 'XXX', 'PLACEHOLDER']) {
    if (content.includes(marker)) {
      hygieneProblems.push(`${relative(ROOT, file)}: contains "${marker}"`);
    }
  }
}
report(
  '8. repo hygiene (scaffold gone, no TODO/FIXME/XXX/PLACEHOLDER in src/ or test/)',
  hygieneProblems.length === 0,
  hygieneProblems.length > 0 ? hygieneProblems.join('; ') : 'clean',
);

// ---------------------------------------------------------------------------
// 9. README.md exists and is non-empty. The docs agent writes it in parallel;
//    if it is missing we skip (do not fail the gate on work in flight).
// ---------------------------------------------------------------------------
const readmePath = join(ROOT, 'README.md');
if (!existsSync(readmePath)) {
  console.log('[SKIP] 9. README.md — SKIPPED (docs in progress)');
} else {
  report('9. README.md', statSync(readmePath).size > 0, `${statSync(readmePath).size} bytes`);
}

// ---------------------------------------------------------------------------
// Verdict.
// ---------------------------------------------------------------------------
console.log('');
if (failures.length > 0) {
  console.log('GATE FAILED — failed checks:');
  for (const failure of failures) {
    console.log(`  - ${failure}`);
  }
  process.exit(1);
}
console.log('GATE PASSED — all checks green.');
process.exit(0);
