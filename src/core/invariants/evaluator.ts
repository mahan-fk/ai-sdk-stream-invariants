import { isKnownChunkType, type UiMessageChunk } from '../chunks';
import type { CheckReport, StreamStats, Violation } from '../types';
import { getInvariant } from './definitions';
import { UiStreamStateMachine } from './state-machine';

export interface CheckOptions {
  strictUnknown?: boolean;
}

// Validity oracle only: well-formed-but-incomplete streams (e.g. vercel/ai#21146, where completed
// tool calls are dropped silently) must pass here; the completeness oracle catches them.
export function checkStream(chunks: readonly UiMessageChunk[], opts?: CheckOptions): CheckReport {
  const strictUnknown = opts?.strictUnknown === true;
  const machine = new UiStreamStateMachine();
  const violations: Violation[] = [];
  let unknownChunks = 0;

  for (const [chunkIndex, chunk] of chunks.entries()) {
    if (!isKnownChunkType(chunk)) {
      unknownChunks += 1;
      if (strictUnknown) {
        violations.push({
          code: 'INV-11',
          message: `unknown or malformed chunk at index ${chunkIndex}: ${describeChunk(chunk)}`,
          issue: getInvariant('INV-11')?.issue ?? null,
          chunkIndex,
          step: null,
          toolCallId: null,
        });
      }
      continue;
    }
    violations.push(...machine.feed(chunk, chunkIndex));
  }

  const machineStats = machine.getStats();
  const stats: StreamStats = {
    chunks: chunks.length,
    steps: machineStats.steps,
    toolCalls: machineStats.toolCalls,
    textParts: machineStats.textParts,
    unknownChunks,
  };

  return { valid: violations.length === 0, violations, stats };
}

function describeChunk(chunk: unknown): string {
  if (typeof chunk !== 'object' || chunk === null) {
    return 'not an object';
  }
  const type = (chunk as Record<string, unknown>).type;
  return typeof type === 'string' ? `type "${type}"` : 'missing type discriminator';
}
