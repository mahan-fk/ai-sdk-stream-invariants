// The CLI runs as a real spawned process; its exit codes are the CI contract
// (0 clean, 1 violations, 2 usage/malformed input) and the report content on
// stdout is asserted, not just the codes. Spawning `bun src/cli/index.ts` with
// cwd pinned to the repo root keeps the fixture paths independent of where
// bun test itself was invoked from.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFixture } from '../corpus/index';

const REPO_ROOT = join(import.meta.dir, '..', '..');

interface CliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): CliResult {
  const proc = Bun.spawnSync({
    cmd: ['bun', 'src/cli/index.ts', ...args],
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout?.toString() ?? '',
    stderr: proc.stderr?.toString() ?? '',
  };
}

// Bun 1.3.14 ignores the spawn `input` option, so stdin is fed by writing the
// FileSink directly; '-' is the CLI's stdin marker.
async function runCliWithStdin(args: string[], stdin: string): Promise<CliResult> {
  const proc = Bun.spawn({
    cmd: ['bun', 'src/cli/index.ts', ...args],
    cwd: REPO_ROOT,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  proc.stdin.write(stdin);
  await proc.stdin.end();
  return {
    exitCode: await proc.exited,
    stdout: await new Response(proc.stdout).text(),
    stderr: await new Response(proc.stderr).text(),
  };
}

function fixtureAsJsonl(dir: string, name: 'buggy.jsonl' | 'fixed.jsonl'): string {
  return `${loadFixture(dir, name)
    .map((chunk) => JSON.stringify(chunk))
    .join('\n')}\n`;
}

describe('stream-invariants check (spawned cli)', () => {
  let workdir: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), 'stream-invariants-cli-'));
  });

  afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  it('exits 0 with the OK summary on a fixed fixture', () => {
    const result = runCli(['check', 'test/corpus/21548/fixed.jsonl']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('OK: 7 chunks, 1 steps, 1 tool calls');
    expect(result.stdout).toContain('completeness not checked: no --source events file given');
  });

  it('exits 1 and prints the INV-01 line for the vercel/ai#21548 buggy fixture', () => {
    const result = runCli(['check', 'test/corpus/21548/buggy.jsonl']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('INV-01 tool-output-before-input');
    expect(result.stdout).toContain('issue=https://github.com/vercel/ai/issues/21548');
    expect(result.stdout).toContain('step=1');
    expect(result.stdout).toContain('toolCallId=call_1');
    expect(result.stdout).toContain('1 violation found');
  });

  it('exits 1 and prints the INV-02 lines for the vercel/ai#18831 buggy fixture', () => {
    const result = runCli(['check', 'test/corpus/18831/buggy.jsonl']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('INV-02 tool-chunk-without-start');
    // steps are 1-based, so the suppressed start belongs to step 2, not step 1
    expect(result.stdout).toContain('step=2');
    expect(result.stdout).toContain('2 violations found');
  });

  it('exits 1 with a merged report for the vercel/ai#21146 buggy fixture with --source', () => {
    const result = runCli([
      'check',
      'test/corpus/21146/buggy.jsonl',
      '--source',
      'test/corpus/21146/source-events.jsonl',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('COMP-01 missing-tool-lifecycle');
    expect(result.stdout).toContain('issue=https://github.com/vercel/ai/issues/21146');
    // the summary names both oracles, which is the evidence the reports were merged
    expect(result.stdout).toContain('1 violation found (0 validity, 1 completeness)');
  });

  it('exits 0 with a merged OK summary for the vercel/ai#21146 fixed fixture with --source', () => {
    const result = runCli([
      'check',
      'test/corpus/21146/fixed.jsonl',
      '--source',
      'test/corpus/21146/source-events.jsonl',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('OK: 11 chunks, 1 steps, 1 tool calls');
  });

  it('exits 2 on malformed JSONL and reports the offending line number', () => {
    const malformed = join(workdir, 'malformed.jsonl');
    writeFileSync(malformed, '{"type": "start"}\n{"type": "start-step"}\n{not json}\n');
    const result = runCli(['check', malformed]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`line 3: invalid JSON`);
    expect(result.stdout).not.toContain('OK:');
  });

  it('exits 2 on a missing stream file', () => {
    const result = runCli(['check', 'test/corpus/21548/nope.jsonl']);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("cannot read stream file 'test/corpus/21548/nope.jsonl'");
  });

  it('exits 2 on an invalid --format value', () => {
    const result = runCli(['check', 'test/corpus/21548/fixed.jsonl', '--format', 'yaml']);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--format');
    expect(result.stderr).toContain('must be "text" or "json"');
  });

  it('--format json prints parseable JSON with violations[].code', () => {
    const result = runCli(['check', 'test/corpus/21548/buggy.jsonl', '--format', 'json']);
    expect(result.exitCode).toBe(1);
    const parsed = JSON.parse(result.stdout) as { valid: boolean; violations: { code: string }[] };
    expect(parsed.valid).toBe(false);
    expect(parsed.violations.map((violation) => violation.code)).toEqual(['INV-01']);
  });

  it('--format json with --source prints the merged JSON report', () => {
    const result = runCli([
      'check',
      'test/corpus/21146/buggy.jsonl',
      '--source',
      'test/corpus/21146/source-events.jsonl',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(1);
    const parsed = JSON.parse(result.stdout) as {
      valid: boolean;
      violations: { code: string }[];
      completeness: { valid: boolean };
    };
    expect(parsed.valid).toBe(false);
    expect(parsed.completeness.valid).toBe(false);
    expect(parsed.violations.map((violation) => violation.code)).toEqual(['COMP-01']);
  });

  it('reads the stream from stdin via "-"', async () => {
    const buggy = await runCliWithStdin(['check', '-'], fixtureAsJsonl('21548', 'buggy.jsonl'));
    expect(buggy.exitCode).toBe(1);
    expect(buggy.stdout).toContain('INV-01 tool-output-before-input');
    expect(buggy.stdout).toContain('1 violation found');

    const fixed = await runCliWithStdin(['check', '-'], fixtureAsJsonl('21548', 'fixed.jsonl'));
    expect(fixed.exitCode).toBe(0);
    expect(fixed.stdout).toContain('OK: 7 chunks, 1 steps, 1 tool calls');
  });
});
