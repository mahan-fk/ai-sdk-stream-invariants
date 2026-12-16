// `stream-invariants check` — the CLI surface over the two oracles.
//
// Exit codes are the CI contract and are asserted by the integration tests:
//   0  clean stream (and complete, when --source is given)
//   1  violations found (report on stdout; machine-readable with --format json)
//   2  usage error, unreadable file, or malformed input (every offending line is reported)
//
// Library modules report; this command is the only place that prints.

import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { parseJsonlStream } from '../../adapters/jsonl';
import { checkCompleteness } from '../../core/completeness/differ';
import { deriveExpectations, type SourceToolEvent } from '../../core/completeness/expectations';
import { getInvariant } from '../../core/invariants/definitions';
import { checkStream } from '../../core/invariants/evaluator';
import type { CheckReport, Result, StreamStats, Violation } from '../../core/types';

// Kept as one long line: commander wraps the description to the terminal width,
// so manual line breaks would render ragged.
const PROBLEM = [
  'Check a recorded Vercel AI SDK UI message stream (JSONL, one UIMessageChunk per line) against',
  "the protocol's ordering and lifecycle invariants: tool output before tool input, tool chunks with",
  'no start, steps closed while parts are open, chunks after error, and toolCallIds re-emitted across',
  'steps (vercel/ai #18831, #21548, #11415). With --source, also diff the tool lifecycles the stream',
  'actually delivered against the tool events the agent emitted, catching well-formed streams that',
  'silently dropped tool calls (vercel/ai #21146, #22806).',
].join(' ');

const EXIT_CODES = [
  'Exit codes:',
  '  0  valid stream (and complete, when --source is given)',
  '  1  violations found (report on stdout)',
  '  2  usage error, unreadable file, or malformed input (every offending line is reported)',
].join('\n');

// The INVARIANTS table covers the validity codes (INV-01..INV-11) only; the completeness
// codes and their ids are documented on checkCompleteness in src/core/completeness/differ.ts
// and mirrored here so text output can name them too.
const COMPLETENESS_INVARIANT_IDS: Readonly<Record<string, string>> = {
  'COMP-01': 'missing-tool-lifecycle',
  'COMP-02': 'missing-tool-output',
  'COMP-03': 'unexpected-tool-lifecycle',
};

interface CheckCommandOptions {
  source?: string;
  format: 'text' | 'json';
  strict?: boolean;
}

/** Report printed and exit code returned when --source was given (validity + completeness). */
interface MergedCheckReport {
  valid: boolean;
  violations: Violation[];
  stats: StreamStats;
  completeness: CheckReport;
}

type TextReport = CheckReport | MergedCheckReport;

interface SourceFileError {
  /** Location of the offending value, e.g. 'line 4' (JSONL) or 'events[2]' (JSON array). */
  at: string;
  message: string;
}

class InputError extends Error {}

/**
 * Build and run the full `stream-invariants` commander program (the `check`
 * subcommand plus its options and help) against `argv`, and return the process
 * exit code. Commander is configured to throw instead of calling process.exit,
 * so the exit code always flows back through here.
 */
export async function runCheck(argv: readonly string[]): Promise<number> {
  let actionExitCode = 0;

  const check = new Command('check')
    .description(PROBLEM)
    .argument('<streamFile>', 'JSONL stream file (one chunk per line), or "-" to read stdin')
    .option(
      '--source <eventsFile>',
      'source tool-events file (JSONL of on_tool_start/on_tool_end objects, or a JSON array file); enables completeness checking',
    )
    .option('--format <format>', 'output format: text or json', parseFormatOption, 'text')
    .option('--strict', 'report unknown chunk types as violations (INV-11)')
    .addHelpText('after', `\n${EXIT_CODES}`)
    .action(async (streamFile: string, options: CheckCommandOptions) => {
      actionExitCode = await executeCheck(streamFile, options);
    });

  const program = new Command()
    .name('stream-invariants')
    .description(PROBLEM)
    .version('0.1.0')
    .addHelpText('after', `\n${EXIT_CODES}`)
    .action((_options: unknown, command: Command) => {
      const first = command.args[0];
      const expected = 'expected "stream-invariants check <streamFile>"';
      const detail =
        first === undefined
          ? `missing subcommand: ${expected}`
          : `unknown command '${first}': ${expected}`;
      command.error(detail, { code: 'commander.usage', exitCode: 2 });
    });

  program.addCommand(check);
  // Throw instead of process.exit so runCheck owns every exit code. Commander keeps
  // one _exit per command object, so both levels need the override.
  program.exitOverride();
  check.exitOverride();

  try {
    await program.parseAsync([...argv], { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) {
      // help/version output already went to stdout; everything else is a usage error
      const isHelpOrVersion =
        error.code === 'commander.helpDisplayed' || error.code === 'commander.version';
      return isHelpOrVersion ? 0 : 2;
    }
    throw error;
  }
  return actionExitCode;
}

function parseFormatOption(value: string): 'text' | 'json' {
  if (value !== 'text' && value !== 'json') {
    throw new InvalidArgumentError('must be "text" or "json"');
  }
  return value;
}

async function executeCheck(streamFile: string, options: CheckCommandOptions): Promise<number> {
  try {
    if (streamFile === '-' && options.source === '-') {
      throw new InputError("cannot read both the stream and the source events from stdin ('-')");
    }
    const streamText = await readInputText(streamFile, 'stream file');
    const parsedStream = parseJsonlStream(streamText);
    if (!parsedStream.ok) {
      printInputErrors(
        inputLabel(streamFile),
        parsedStream.error.map((error) => ({ at: `line ${error.line}`, message: error.message })),
      );
      return 2;
    }

    const validity = checkStream(parsedStream.value, { strictUnknown: options.strict === true });

    if (options.source === undefined) {
      if (options.format === 'json') {
        printJson(validity);
      } else {
        printTextReport(validity, null);
        console.log('completeness not checked: no --source events file given');
      }
      return validity.valid ? 0 : 1;
    }

    const sourceText = await readInputText(options.source, 'source events file');
    const parsedEvents = parseSourceEvents(sourceText);
    if (!parsedEvents.ok) {
      printInputErrors(inputLabel(options.source), parsedEvents.error);
      return 2;
    }
    const expectations = deriveExpectations(parsedEvents.value);
    if (!expectations.ok) {
      console.error(`${inputLabel(options.source)}: ${expectations.error}`);
      return 2;
    }

    const completeness = checkCompleteness(parsedStream.value, expectations.value);
    const merged = mergeReports(validity, completeness);
    if (options.format === 'json') {
      printJson(merged);
    } else {
      printTextReport(merged, completeness);
    }
    return merged.valid ? 0 : 1;
  } catch (error) {
    if (error instanceof InputError) {
      console.error(`stream-invariants: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

function mergeReports(validity: CheckReport, completeness: CheckReport): MergedCheckReport {
  return {
    valid: validity.valid && completeness.valid,
    // Array.prototype.sort is stable, so equal chunkIndex keeps validity before completeness
    violations: [...validity.violations, ...completeness.violations].sort(
      (a, b) => a.chunkIndex - b.chunkIndex,
    ),
    stats: validity.stats,
    completeness,
  };
}

function printTextReport(report: TextReport, completeness: CheckReport | null): void {
  for (const violation of report.violations) {
    console.log(formatViolation(violation));
  }
  if (!report.valid) {
    const total = report.violations.length;
    const summary =
      completeness === null
        ? `${total} violation${total === 1 ? '' : 's'} found`
        : `${total} violation${total === 1 ? '' : 's'} found (${total - completeness.violations.length} validity, ${completeness.violations.length} completeness)`;
    console.log(summary);
    return;
  }
  const { chunks, steps, toolCalls } = report.stats;
  console.log(`OK: ${chunks} chunks, ${steps} steps, ${toolCalls} tool calls`);
  if (chunks === 0) {
    console.log('note: empty stream');
  }
}

function formatViolation(violation: Violation): string {
  const id =
    getInvariant(violation.code)?.id ?? COMPLETENESS_INVARIANT_IDS[violation.code] ?? 'unknown';
  const fields = [
    violation.code,
    id,
    `issue=${toIssueLink(violation.issue) ?? '-'}`,
    `chunk=${violation.chunkIndex}`,
    `step=${violation.step === null ? '-' : violation.step}`,
    `toolCallId=${violation.toolCallId ?? '-'}`,
  ];
  return `${fields.join(' ')} — ${violation.message}`;
}

// Core emits full GitHub URLs for the INV codes but the short 'owner/repo#123' slug
// for COMP-01; normalize slugs so text output always shows a clickable link.
function toIssueLink(issue: string | null): string | null {
  if (issue === null) {
    return null;
  }
  if (issue.startsWith('http')) {
    return issue;
  }
  const match = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(issue);
  return match === null ? issue : `https://github.com/${match[1]}/issues/${match[2]}`;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printInputErrors(label: string, errors: readonly SourceFileError[]): void {
  for (const error of errors) {
    console.error(`${label}: ${error.at}: ${error.message}`);
  }
}

function inputLabel(path: string): string {
  return path === '-' ? 'stdin' : path;
}

async function readInputText(path: string, kind: string): Promise<string> {
  if (path === '-') {
    if (process.stdin.isTTY === true) {
      throw new InputError(
        `${kind} '-' refers to stdin, but stdin is a terminal; pipe a stream in`,
      );
    }
    try {
      return await Bun.stdin.text();
    } catch (error) {
      throw new InputError(`cannot read ${kind} from stdin: ${describeThrown(error)}`);
    }
  }
  try {
    return await Bun.file(path).text();
  } catch (error) {
    throw new InputError(`cannot read ${kind} '${path}': ${describeThrown(error)}`);
  }
}

function parseSourceEvents(text: string): Result<SourceToolEvent[], SourceFileError[]> {
  // A source file is a JSON array when its first non-whitespace character is '['
  return text.trimStart().startsWith('[')
    ? parseSourceEventArray(text)
    : parseSourceEventJsonl(text);
}

function parseSourceEventArray(text: string): Result<SourceToolEvent[], SourceFileError[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: [{ at: 'file', message: `invalid JSON: ${describeThrown(error)}` }],
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      error: [{ at: 'file', message: 'expected a JSON array of source events' }],
    };
  }

  const events: SourceToolEvent[] = [];
  const errors: SourceFileError[] = [];
  for (const [index, element] of parsed.entries()) {
    if (isSourceToolEvent(element)) {
      events.push(element);
      continue;
    }
    errors.push({ at: `events[${index}]`, message: describeSourceEventProblem(element) });
  }
  return errors.length > 0 ? { ok: false, error: errors } : { ok: true, value: events };
}

function parseSourceEventJsonl(text: string): Result<SourceToolEvent[], SourceFileError[]> {
  const events: SourceToolEvent[] = [];
  const errors: SourceFileError[] = [];
  for (const [offset, rawLine] of text.split('\n').entries()) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const at = `line ${offset + 1}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      errors.push({ at, message: `invalid JSON: ${describeThrown(error)}` });
      continue;
    }
    if (isSourceToolEvent(parsed)) {
      events.push(parsed);
    } else {
      errors.push({ at, message: describeSourceEventProblem(parsed) });
    }
  }
  return errors.length > 0 ? { ok: false, error: errors } : { ok: true, value: events };
}

// Mirrors the runtime shape validation inside deriveExpectations (which reports by
// event index); kept line-local here so the CLI can cite the physical line instead.
function isSourceToolEvent(value: unknown): value is SourceToolEvent {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const event = value as Record<string, unknown>;
  return (
    (event.type === 'on_tool_start' || event.type === 'on_tool_end') &&
    typeof event.step === 'number' &&
    Number.isFinite(event.step) &&
    typeof event.toolCallId === 'string' &&
    typeof event.toolName === 'string'
  );
}

function describeSourceEventProblem(value: unknown): string {
  if (typeof value !== 'object' || value === null) {
    return `expected a source event object, got ${describeJsonKind(value)}`;
  }
  const event = value as Record<string, unknown>;
  if (event.type !== 'on_tool_start' && event.type !== 'on_tool_end') {
    return `unknown source event type ${JSON.stringify(event.type) ?? 'undefined'}`;
  }
  if (typeof event.step !== 'number' || !Number.isFinite(event.step)) {
    return 'step must be a finite number';
  }
  if (typeof event.toolCallId !== 'string') {
    return 'toolCallId must be a string';
  }
  if (typeof event.toolName !== 'string') {
    return 'toolName must be a string';
  }
  return 'not a source tool event';
}

function describeJsonKind(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function describeThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
