// In-process coverage of the CLI surface. The spawned end-to-end tests in
// cli.test.ts assert the same exit codes as real processes, but a spawned
// process is invisible to bun's coverage report, so src/cli/index.ts and
// src/cli/commands/check.ts would never appear in it. runCheck builds the
// commander program with exitOverride (no process.exit), which makes the full
// surface callable in-process; console.log/console.error are swapped for the
// duration of each call so the printed report stays assertable.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCheck } from '../../src/cli/commands/check';
import '../../src/core/types';

const REPO_ROOT = join(import.meta.dir, '..', '..');

interface Captured {
  code: number;
  out: string;
  err: string;
}

async function runCheckCaptured(argv: readonly string[]): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = ((...args: unknown[]) => {
    out.push(args.map(String).join(' '));
  }) as typeof console.log;
  console.error = ((...args: unknown[]) => {
    err.push(args.map(String).join(' '));
  }) as typeof console.error;
  try {
    const code = await runCheck(argv);
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe('stream-invariants check (in-process runCheck)', () => {
  let workdir: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), 'stream-invariants-inprocess-'));
  });

  afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  it('exits 0 with the OK text summary on a fixed fixture', async () => {
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21548/fixed.jsonl'),
    ]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('OK: 7 chunks, 1 steps, 1 tool calls');
    expect(result.out).toContain('completeness not checked: no --source events file given');
  });

  it('exits 1 with the merged text report for vercel/ai#21146 with --source', async () => {
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21146/buggy.jsonl'),
      '--source',
      join(REPO_ROOT, 'test/corpus/21146/source-events.jsonl'),
    ]);
    expect(result.code).toBe(1);
    expect(result.out).toContain('COMP-01 missing-tool-lifecycle');
    expect(result.out).toContain('issue=https://github.com/vercel/ai/issues/21146');
    expect(result.out).toContain('1 violation found (0 validity, 1 completeness)');
  });

  it('exits 0 with the empty-stream note on an empty file', async () => {
    const empty = join(workdir, 'empty.jsonl');
    writeFileSync(empty, '');
    const result = await runCheckCaptured(['check', empty]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('OK: 0 chunks, 0 steps, 0 tool calls');
    expect(result.out).toContain('note: empty stream');
  });

  it('exits 1 with parseable JSON for --format json', async () => {
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21548/buggy.jsonl'),
      '--format',
      'json',
    ]);
    expect(result.code).toBe(1);
    const parsed = JSON.parse(result.out) as { valid: boolean; violations: { code: string }[] };
    expect(parsed.valid).toBe(false);
    expect(parsed.violations.map((violation) => violation.code)).toEqual(['INV-01']);
  });

  it('exits 2 and reports the offending line on malformed JSONL', async () => {
    const malformed = join(workdir, 'malformed.jsonl');
    writeFileSync(malformed, '{"type": "start"}\n{"type": "start-step"}\n{not json}\n');
    const result = await runCheckCaptured(['check', malformed]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('line 3: invalid JSON');
  });

  it('exits 2 naming the file when the stream file is unreadable', async () => {
    const missing = join(workdir, 'nope.jsonl');
    const result = await runCheckCaptured(['check', missing]);
    expect(result.code).toBe(2);
    expect(result.err).toContain(`cannot read stream file '${missing}'`);
  });

  it("exits 2 when both stream and source would read stdin ('-')", async () => {
    const result = await runCheckCaptured(['check', '-', '--source', '-']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('cannot read both the stream and the source events from stdin');
  });

  it('exits 2 on an invalid --format value', async () => {
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21548/fixed.jsonl'),
      '--format',
      'yaml',
    ]);
    expect(result.code).toBe(2);
  });

  it('exits 2 reporting every offending element of a JSON-array source file', async () => {
    const events = [
      { type: 'on_tool_start', step: 1, toolCallId: 'call_1', toolName: 'search' },
      42,
      null,
      'oops',
      { type: 'on_tool_call', step: 1, toolCallId: 'call_1', toolName: 'search' },
      { type: 'on_tool_start', step: 'x', toolCallId: 'call_1', toolName: 'search' },
      { type: 'on_tool_start', step: 1, toolCallId: 7, toolName: 'search' },
      { type: 'on_tool_start', step: 1, toolCallId: 'call_1', toolName: 7 },
    ];
    const arraySource = join(workdir, 'events-array.json');
    writeFileSync(arraySource, JSON.stringify(events));
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21548/fixed.jsonl'),
      '--source',
      arraySource,
    ]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('events[1]: expected a source event object, got number');
    expect(result.err).toContain('events[2]: expected a source event object, got null');
    expect(result.err).toContain('events[3]: expected a source event object, got string');
    expect(result.err).toContain('events[4]: unknown source event type "on_tool_call"');
    expect(result.err).toContain('events[5]: step must be a finite number');
    expect(result.err).toContain('events[6]: toolCallId must be a string');
    expect(result.err).toContain('events[7]: toolName must be a string');
  });

  it('exits 2 on a JSON-array source file that is not valid JSON', async () => {
    const broken = join(workdir, 'events-broken.json');
    writeFileSync(broken, '[1, 2');
    const result = await runCheckCaptured([
      'check',
      join(REPO_ROOT, 'test/corpus/21548/fixed.jsonl'),
      '--source',
      broken,
    ]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('invalid JSON');
  });

  it('maps commander help, version and unknown-subcommand errors to exit codes', async () => {
    expect((await runCheckCaptured(['--version'])).code).toBe(0);
    expect((await runCheckCaptured(['--help'])).code).toBe(0);
    expect((await runCheckCaptured([])).code).toBe(2);
    expect((await runCheckCaptured(['frobnicate'])).code).toBe(2);
  });

  it('src/cli/index.ts bridges process.argv into runCheck and the exit code', async () => {
    const argv = process.argv;
    const exitCode = process.exitCode;
    process.argv = [argv[0] ?? 'bun', 'src/cli/index.ts', '--version'];
    try {
      await import('../../src/cli/index');
      expect(process.exitCode).toBe(0);
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
    }
  });
});
