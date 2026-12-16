// Vitest custom matcher for the stream invariants, delivered WITHOUT importing
// Vitest: this repo tests with bun:test and must not depend on a second test
// framework, while consumers on Vitest get the matcher shapes below. Wiring:
//   import { streamInvariantsVitestExtend } from 'ai-sdk-stream-invariants/src/matcher/vitest';
//   expect.extend(streamInvariantsVitestExtend);
//   expect(recordedChunks).toMatchStreamInvariants();

import { isAiSdkChunk } from '../adapters/ai-sdk';
import type { UiMessageChunk } from '../core/chunks';
import { checkStream } from '../core/invariants/evaluator';

export { isAiSdkChunk };

export interface MatcherResult {
  pass: boolean;
  message: () => string;
}

/**
 * Assert that a recorded chunk sequence is a valid UI message stream. The
 * input is structural-guarded per chunk (the adapter guard, so the message
 * matches what parseJsonlStream would reject), then run through the validity
 * oracle (checkStream). Completeness is a separate oracle with its own source
 * events input and is intentionally not folded in here.
 */
export function toMatchStreamInvariants(chunks: readonly unknown[]): MatcherResult {
  if (!Array.isArray(chunks)) {
    return {
      pass: false,
      message: () =>
        `expected an array of UI message stream chunks, got ${describeJsonKind(chunks)}`,
    };
  }

  const guarded: UiMessageChunk[] = [];
  for (const [index, chunk] of chunks.entries()) {
    if (!isAiSdkChunk(chunk)) {
      return {
        pass: false,
        message: () =>
          `chunk at index ${index} is not a UI message stream chunk (${describeChunkType(chunk)})`,
      };
    }
    guarded.push(chunk);
  }

  const report = checkStream(guarded);
  if (report.valid) {
    return {
      pass: true,
      message: () =>
        `expected the stream to violate an invariant, but it is valid: ${report.stats.chunks} chunks, ${report.stats.steps} steps, ${report.stats.toolCalls} tool calls`,
    };
  }

  const lines = report.violations.map(
    (violation) =>
      `  ${violation.code} (${violation.issue ?? 'no linked issue'}): ${violation.message}`,
  );
  return {
    pass: false,
    message: () => `stream violates ${report.violations.length} invariant(s):\n${lines.join('\n')}`,
  };
}

export const streamInvariantsVitestExtend = { toMatchStreamInvariants } as const;

function describeChunkType(chunk: unknown): string {
  if (typeof chunk !== 'object' || chunk === null) {
    return `expected an object, got ${describeJsonKind(chunk)}`;
  }
  const type = (chunk as Record<string, unknown>).type;
  return typeof type === 'string' ? `unknown or malformed type "${type}"` : 'missing type field';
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
