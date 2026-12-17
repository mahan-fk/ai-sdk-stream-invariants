// Reproducible benchmark of the public API of ai-sdk-stream-invariants.
//
// Determinism: every fixture comes from the seeded mock factories (fixed seed
// 20261216, no Math.random anywhere), so the measured data is byte-identical
// between runs; only wall-clock timings vary, and medians smooth most of that.
// Timing uses performance.now around synchronous calls only.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import {
  checkCompleteness,
  checkStream,
  deriveExpectations,
  type MockStreamOptions,
  mockSourceEvents,
  mockStream,
  parseJsonlStream,
  type UiMessageChunk,
} from '../src/index';

const SEED = 20261216;
// Median (not mean) of 30 runs: single runs are skewed by GC pauses and
// scheduler preemption, and the median ignores those outliers. p95 shows the
// slow tail so README readers can see the worst case too.
const RUNS = 30;
const CLI_RUNS = 5;
const REPO_ROOT = join(import.meta.dir, '..');

// This shape emits 13 chunks per step (1 start-step + 2 text parts x 3 chunks
// + 5 tool-lifecycle chunks + 1 finish-step); the step counts below land the
// streams near the 100 / 1k / 10k chunk targets.
const SHAPE = {
  toolsPerStep: 1,
  textPartsPerStep: 2,
  deltasPerTool: 2,
  includeStart: true,
} as const satisfies Omit<MockStreamOptions, 'steps' | 'seed'>;

const LARGE_STEPS = 769; // 9999 chunks at SHAPE
const TARGETS = [
  { label: 'small', steps: 8 }, // ~106 chunks
  { label: 'medium', steps: 76 }, // ~990 chunks
  { label: 'large', steps: LARGE_STEPS }, // ~9999 chunks
] as const;

interface ThroughputRow {
  label: string;
  steps: number;
  chunks: number;
  medianMs: number;
  p95Ms: number;
  medianChunksPerMs: number;
  p95ChunksPerMs: number;
  medianChunksPerSec: number;
  p95ChunksPerSec: number;
}

interface CompletenessRow {
  chunks: number;
  expectations: number;
  violations: number;
  medianMs: number;
  p95Ms: number;
}

interface ParseRow {
  chunks: number;
  bytes: number;
  medianMs: number;
  p95Ms: number;
  medianBytesPerSec: number;
  p95BytesPerSec: number;
}

interface CliRow {
  fixtureChunks: number;
  medianMs: number;
  p95Ms: number;
  timesMs: number[];
}

interface BenchEnvironment {
  cpu: string;
  totalMemBytes: number;
  bunVersion: string;
  aiVersion: string;
  timestamp: string;
}

interface BenchResults {
  meta: { script: string; seed: number; runs: number; cliRuns: number };
  environment: BenchEnvironment;
  checkStream: ThroughputRow[];
  checkCompleteness: CompletenessRow;
  parseJsonlStream: ParseRow;
  cliColdStart: CliRow;
}

// Nearest-rank percentile: the ceil(p*n)-th smallest sample, so p95 of 30 is
// the 29th of 30 sorted samples.
function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toJsonl(chunks: readonly UiMessageChunk[]): string {
  return `${chunks.map((chunk) => JSON.stringify(chunk)).join('\n')}\n`;
}

function benchCheckStream(): ThroughputRow[] {
  const rows: ThroughputRow[] = [];
  for (const target of TARGETS) {
    const opts: MockStreamOptions = { ...SHAPE, steps: target.steps, seed: SEED };
    const chunks = mockStream(opts);
    const report = checkStream(chunks);
    if (!report.valid) {
      throw new Error(`seeded mock stream must be valid: ${report.violations[0]?.message ?? ''}`);
    }
    checkStream(chunks); // warm-up: JIT tier-up and IC fills before timed runs
    const timesMs: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      const start = performance.now();
      checkStream(chunks);
      timesMs.push(performance.now() - start);
    }
    const perMs = timesMs.map((ms) => chunks.length / ms);
    rows.push({
      label: target.label,
      steps: target.steps,
      chunks: chunks.length,
      medianMs: round(percentile(timesMs, 0.5), 3),
      p95Ms: round(percentile(timesMs, 0.95), 3),
      medianChunksPerMs: round(percentile(perMs, 0.5), 3),
      p95ChunksPerMs: round(percentile(perMs, 0.95), 3),
      medianChunksPerSec: Math.round(percentile(perMs, 0.5) * 1000),
      p95ChunksPerSec: Math.round(percentile(perMs, 0.95) * 1000),
    });
  }
  return rows;
}

function benchCompleteness(chunks: readonly UiMessageChunk[]): CompletenessRow {
  const events = mockSourceEvents({ ...SHAPE, steps: LARGE_STEPS, seed: SEED });
  const derived = deriveExpectations(events);
  if (!derived.ok) {
    throw new Error(`deriveExpectations rejected the seeded events: ${derived.error}`);
  }
  const expected = derived.value;
  const first = checkCompleteness(chunks, expected);
  if (!first.valid) {
    throw new Error(`seeded stream must be complete: ${first.violations[0]?.message ?? ''}`);
  }
  checkCompleteness(chunks, expected); // warm-up
  const timesMs: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now();
    checkCompleteness(chunks, expected);
    timesMs.push(performance.now() - start);
  }
  return {
    chunks: chunks.length,
    expectations: expected.length,
    violations: first.violations.length,
    medianMs: round(percentile(timesMs, 0.5), 3),
    p95Ms: round(percentile(timesMs, 0.95), 3),
  };
}

function benchParse(chunks: readonly UiMessageChunk[]): ParseRow {
  const jsonl = toJsonl(chunks);
  const bytes = new TextEncoder().encode(jsonl).length;
  const parsed = parseJsonlStream(jsonl);
  if (!parsed.ok) {
    throw new Error(`seeded JSONL must parse cleanly: ${parsed.error[0]?.message ?? ''}`);
  }
  parseJsonlStream(jsonl); // warm-up
  const timesMs: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now();
    parseJsonlStream(jsonl);
    timesMs.push(performance.now() - start);
  }
  const perSec = timesMs.map((ms) => (bytes / ms) * 1000);
  return {
    chunks: parsed.value.length,
    bytes,
    medianMs: round(percentile(timesMs, 0.5), 3),
    p95Ms: round(percentile(timesMs, 0.95), 3),
    medianBytesPerSec: Math.round(percentile(perSec, 0.5)),
    p95BytesPerSec: Math.round(percentile(perSec, 0.95)),
  };
}

function benchCliColdStart(): CliRow {
  const fixtureChunks = mockStream({ ...SHAPE, steps: 2, seed: SEED });
  const dir = mkdtempSync(join(tmpdir(), 'stream-invariants-bench-'));
  const fixturePath = join(dir, 'fixture.jsonl');
  writeFileSync(fixturePath, toJsonl(fixtureChunks));
  try {
    const timesMs: number[] = [];
    for (let run = 0; run < CLI_RUNS; run += 1) {
      const start = performance.now();
      // process.execPath is the running bun binary: spawning `bun` without
      // depending on PATH differences between environments.
      const child = spawnSync(process.execPath, ['src/cli/index.ts', 'check', fixturePath], {
        cwd: REPO_ROOT,
      });
      timesMs.push(round(performance.now() - start, 1));
      if (child.error) {
        throw new Error(`failed to spawn the CLI: ${child.error.message}`);
      }
      if (child.status !== 0) {
        throw new Error(`CLI exited with ${child.status}: ${child.stderr.toString()}`);
      }
    }
    return {
      fixtureChunks: fixtureChunks.length,
      medianMs: round(percentile(timesMs, 0.5), 1),
      p95Ms: round(percentile(timesMs, 0.95), 1),
      timesMs,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function environment(): BenchEnvironment {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return {
    cpu: cpus()[0]?.model ?? 'unknown',
    totalMemBytes: totalmem(),
    bunVersion: process.versions.bun,
    aiVersion: pkg.dependencies?.ai ?? pkg.devDependencies?.ai ?? 'unknown',
    timestamp: new Date().toISOString(),
  };
}

// One measurement per row so the CSV mirrors results.json without nesting.
function toCsv(results: BenchResults): string {
  const lines = ['benchmark,scale,unit,median,p95'];
  for (const row of results.checkStream) {
    lines.push(
      `checkStream,${row.chunks} chunks,chunks/ms,${row.medianChunksPerMs},${row.p95ChunksPerMs}`,
    );
    lines.push(
      `checkStream,${row.chunks} chunks,chunks/sec,${row.medianChunksPerSec},${row.p95ChunksPerSec}`,
    );
  }
  const comp = results.checkCompleteness;
  lines.push(`checkCompleteness,${comp.chunks} chunks,ms,${comp.medianMs},${comp.p95Ms}`);
  const parse = results.parseJsonlStream;
  lines.push(
    `parseJsonlStream,${parse.chunks} chunks,bytes/sec,${parse.medianBytesPerSec},${parse.p95BytesPerSec}`,
  );
  const cli = results.cliColdStart;
  lines.push(`cliColdStart,${cli.fixtureChunks} chunks fixture,ms,${cli.medianMs},${cli.p95Ms}`);
  return `${lines.join('\n')}\n`;
}

function printTable(results: BenchResults): void {
  const env = results.environment;
  console.log(
    `benchmark: ai-sdk-stream-invariants public API (seed ${SEED}, ${RUNS} timed runs, median + p95)`,
  );
  console.log(
    `environment: cpu=${env.cpu} | ram=${round(env.totalMemBytes / 1024 ** 3, 1)} GB | bun=${env.bunVersion}` +
      ` | ai=${env.aiVersion} | ${env.timestamp}`,
  );
  console.log('');
  console.log('[a] checkStream throughput');
  console.log(
    '  size      chunks    median ms      p95 ms   med chunks/ms  p95 chunks/ms' +
      '   med chunks/sec  p95 chunks/sec',
  );
  for (const row of results.checkStream) {
    console.log(
      `  ${row.label.padEnd(8)} ${String(row.chunks).padStart(7)} ${row.medianMs.toFixed(3).padStart(11)}` +
        ` ${row.p95Ms.toFixed(3).padStart(11)} ${row.medianChunksPerMs.toFixed(3).padStart(14)}` +
        ` ${row.p95ChunksPerMs.toFixed(3).padStart(14)}` +
        ` ${row.medianChunksPerSec.toLocaleString('en-US').padStart(15)}` +
        ` ${row.p95ChunksPerSec.toLocaleString('en-US').padStart(15)}`,
    );
  }
  const comp = results.checkCompleteness;
  console.log('');
  console.log('[b] checkCompleteness on the 10k-chunk stream vs mockSourceEvents expectations');
  console.log(
    `  chunks=${comp.chunks} expectations=${comp.expectations} violations=${comp.violations}`,
  );
  console.log(`  median=${comp.medianMs.toFixed(3)} ms  p95=${comp.p95Ms.toFixed(3)} ms`);
  const parse = results.parseJsonlStream;
  console.log('');
  console.log('[c] parseJsonlStream on the serialized 10k-chunk JSONL string');
  console.log(`  bytes=${parse.bytes} chunks=${parse.chunks}`);
  console.log(`  median=${parse.medianMs.toFixed(3)} ms  p95=${parse.p95Ms.toFixed(3)} ms`);
  console.log(
    `  median=${parse.medianBytesPerSec.toLocaleString('en-US')} bytes/sec` +
      `  p95=${parse.p95BytesPerSec.toLocaleString('en-US')} bytes/sec`,
  );
  const cli = results.cliColdStart;
  console.log('');
  console.log('[d] CLI cold start (bun src/cli/index.ts check <tmp fixture>, 5 runs)');
  console.log(`  fixture=${cli.fixtureChunks} chunks (written to os.tmpdir(), cleaned up)`);
  console.log(`  median=${cli.medianMs.toFixed(1)} ms  p95=${cli.p95Ms.toFixed(1)} ms`);
}

const largeChunks = mockStream({ ...SHAPE, steps: LARGE_STEPS, seed: SEED });

const results: BenchResults = {
  meta: { script: 'bench/bench.ts', seed: SEED, runs: RUNS, cliRuns: CLI_RUNS },
  environment: environment(),
  checkStream: benchCheckStream(),
  checkCompleteness: benchCompleteness(largeChunks),
  parseJsonlStream: benchParse(largeChunks),
  cliColdStart: benchCliColdStart(),
};

const resultsDir = join(import.meta.dir, 'results');
mkdirSync(resultsDir, { recursive: true });
const jsonPath = join(resultsDir, 'results.json');
const csvPath = join(resultsDir, 'results.csv');
writeFileSync(jsonPath, `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(csvPath, toCsv(results));
printTable(results);
console.log('');
console.log(`wrote ${jsonPath}`);
console.log(`wrote ${csvPath}`);
