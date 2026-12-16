// Completeness oracle, stream side: reconstruct the tool lifecycles the UI
// message stream actually delivered per (step, toolCallId) and diff them
// against the expectations derived from source events. This is the only
// oracle that catches well-formed-but-incomplete streams (vercel/ai#21146:
// values-only streams drop tool-input-start / tool-output-available while the
// final message still has the tool parts; vercel/ai#22806: direct model
// streams drop tool_call_chunks entirely).
//
// Known limitation, by design: an output the stream delivers for a lifecycle
// whose source never emitted on_tool_end is not flagged; the three COMP codes
// cover absent lifecycles, absent outputs and unexpected lifecycles only.

import type { UiMessageChunk } from '../chunks';
import type { CheckReport, StreamStats, Violation } from '../types';
import type { ToolLifecycleExpectation } from './expectations';

export interface ToolLifecycleObservation {
  step: number;
  toolCallId: string;
  toolName: string | null;
  inputAvailable: boolean;
  outputAvailable: boolean;
}

interface ReconstructedLifecycle extends ToolLifecycleObservation {
  /**
   * The lifecycle concluded with tool-input-error, tool-output-error or
   * tool-output-denied: the UI was told the tool call failed, so a missing
   * tool-output-available is not a silent drop.
   */
  concludedWithError: boolean;
  firstChunkIndex: number;
  lastChunkIndex: number;
}

interface StreamScan {
  lifecycles: ReconstructedLifecycle[];
  byKey: Map<string, ReconstructedLifecycle>;
  finishStepIndexes: number[];
  startStepCount: number;
  textPartKeys: Set<string>;
  streamError: boolean;
}

function scopedKey(step: number, toolCallId: string): string {
  return `${step}\u0000${toolCallId}`;
}

function getLifecycle(
  scan: Pick<StreamScan, 'lifecycles' | 'byKey'>,
  step: number,
  toolCallId: string,
  index: number,
): ReconstructedLifecycle {
  const key = scopedKey(step, toolCallId);
  const existing = scan.byKey.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const record: ReconstructedLifecycle = {
    step,
    toolCallId,
    toolName: null,
    inputAvailable: false,
    outputAvailable: false,
    concludedWithError: false,
    firstChunkIndex: index,
    lastChunkIndex: index,
  };
  scan.byKey.set(key, record);
  scan.lifecycles.push(record);
  return record;
}

function scanStream(chunks: readonly UiMessageChunk[]): StreamScan {
  const scan: StreamScan = {
    lifecycles: [],
    byKey: new Map(),
    finishStepIndexes: [],
    startStepCount: 0,
    textPartKeys: new Set(),
    streamError: false,
  };
  let step = 0;
  for (const [index, chunk] of chunks.entries()) {
    switch (chunk.type) {
      case 'start-step': {
        step += 1;
        scan.startStepCount += 1;
        break;
      }
      case 'finish-step': {
        scan.finishStepIndexes.push(index);
        break;
      }
      case 'error': {
        scan.streamError = true;
        break;
      }
      case 'text-start':
      case 'text-delta':
      case 'text-end': {
        scan.textPartKeys.add(`${step}\u0000${chunk.id}`);
        break;
      }
      case 'tool-input-start':
      case 'tool-input-delta':
      case 'tool-input-available':
      case 'tool-input-error':
      case 'tool-approval-request':
      case 'tool-output-available':
      case 'tool-output-error':
      case 'tool-output-denied': {
        const record = getLifecycle(scan, step, chunk.toolCallId, index);
        record.lastChunkIndex = index;
        switch (chunk.type) {
          case 'tool-input-start': {
            if (typeof chunk.toolName === 'string' && record.toolName === null) {
              record.toolName = chunk.toolName;
            }
            break;
          }
          case 'tool-input-available': {
            record.inputAvailable = true;
            if (typeof chunk.toolName === 'string' && record.toolName === null) {
              record.toolName = chunk.toolName;
            }
            break;
          }
          case 'tool-input-error': {
            record.concludedWithError = true;
            if (typeof chunk.toolName === 'string' && record.toolName === null) {
              record.toolName = chunk.toolName;
            }
            break;
          }
          case 'tool-output-available': {
            record.outputAvailable = true;
            break;
          }
          case 'tool-output-error':
          case 'tool-output-denied': {
            record.concludedWithError = true;
            break;
          }
          default: {
            // tool-input-delta and tool-approval-request contribute presence only.
            break;
          }
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  return scan;
}

/**
 * Reconstruct the tool lifecycles the stream actually delivered, one
 * observation per (step, toolCallId), in first-appearance order.
 *
 * Steps are counted from the first start-step chunk (chunks before any
 * start-step belong to step 0). inputAvailable is true only after a
 * tool-input-available chunk for that (step, toolCallId); outputAvailable
 * only after a tool-output-available. toolName is the first tool name the
 * stream revealed for the lifecycle, or null when no chunk carried one.
 */
export function reconstructLifecycles(
  chunks: readonly UiMessageChunk[],
): ToolLifecycleObservation[] {
  return scanStream(chunks).lifecycles.map((lifecycle) => ({
    step: lifecycle.step,
    toolCallId: lifecycle.toolCallId,
    toolName: lifecycle.toolName,
    inputAvailable: lifecycle.inputAvailable,
    outputAvailable: lifecycle.outputAvailable,
  }));
}

function missingLifecycleAnchor(
  scan: StreamScan,
  step: number,
  chunks: readonly UiMessageChunk[],
): number {
  const finishIndex = step >= 1 ? scan.finishStepIndexes[step - 1] : undefined;
  if (finishIndex !== undefined) {
    return finishIndex;
  }
  return chunks.length > 0 ? chunks.length - 1 : -1;
}

/**
 * Diff the stream against the tool lifecycles the source events require.
 *
 * Violation codes:
 * - COMP-01 missing-tool-lifecycle: an expected (step, toolCallId) is absent
 *   from the stream entirely (vercel/ai#21146, vercel/ai#22806). Not
 *   suppressed by a stream-level error chunk: the lifecycle is missing
 *   either way, and the error itself is the validity oracle's finding.
 * - COMP-02 missing-tool-output: input arrived (tool-input-available) but no
 *   tool-output-available followed, and nothing explains the absence (no
 *   tool-input-error, tool-output-error, tool-output-denied for that call,
 *   no stream-level error chunk). Distinguishing the errored-tool case from
 *   the silent drop is recorded in the violation message text.
 * - COMP-03 unexpected-tool-lifecycle: the stream delivered a lifecycle with
 *   no matching source event.
 *
 * Stats are derived from the stream: steps counts start-step chunks,
 * toolCalls counts distinct observed (step, toolCallId) lifecycles, textParts
 * counts distinct (step, id) text parts. unknownChunks is always 0: values
 * that are not known chunk types fail the structural guard in the adapter
 * layer and never reach this oracle.
 */
export function checkCompleteness(
  chunks: readonly UiMessageChunk[],
  expected: readonly ToolLifecycleExpectation[],
): CheckReport {
  const scan = scanStream(chunks);
  const violations: Violation[] = [];

  // Duplicate expectations for the same (step, toolCallId) collapse; the last
  // one wins (most recent source state for hasOutput).
  const expectedByKey = new Map<string, ToolLifecycleExpectation>();
  for (const expectation of expected) {
    expectedByKey.set(scopedKey(expectation.step, expectation.toolCallId), expectation);
  }

  for (const expectation of expectedByKey.values()) {
    const observed = scan.byKey.get(scopedKey(expectation.step, expectation.toolCallId));
    if (observed === undefined) {
      violations.push({
        code: 'COMP-01',
        message:
          `missing tool lifecycle: source events report tool "${expectation.toolName}" ` +
          `(toolCallId "${expectation.toolCallId}") in step ${expectation.step}, ` +
          'but the stream never references that toolCallId in that step ' +
          '(silently dropped tool call, cf. vercel/ai#21146 and vercel/ai#22806)',
        issue: 'vercel/ai#21146',
        chunkIndex: missingLifecycleAnchor(scan, expectation.step, chunks),
        step: expectation.step,
        toolCallId: expectation.toolCallId,
      });
      continue;
    }
    if (
      expectation.hasOutput &&
      observed.inputAvailable &&
      !observed.outputAvailable &&
      !observed.concludedWithError &&
      !scan.streamError
    ) {
      violations.push({
        code: 'COMP-02',
        message:
          `missing tool output: toolCallId "${observed.toolCallId}" reached ` +
          `tool-input-available in step ${observed.step} but no tool-output-available followed, ` +
          'and no tool-input-error, tool-output-error, tool-output-denied or stream-level ' +
          'error chunk explains the absence',
        issue: null,
        chunkIndex: observed.lastChunkIndex,
        step: expectation.step,
        toolCallId: expectation.toolCallId,
      });
    }
  }

  for (const observed of scan.lifecycles) {
    if (!expectedByKey.has(scopedKey(observed.step, observed.toolCallId))) {
      violations.push({
        code: 'COMP-03',
        message:
          `unexpected tool lifecycle: the stream delivered tool chunks for toolCallId ` +
          `"${observed.toolCallId}" in step ${observed.step}, but the source events contain ` +
          'no on_tool_start for that toolCallId in that step',
        issue: null,
        chunkIndex: observed.firstChunkIndex,
        step: observed.step,
        toolCallId: observed.toolCallId,
      });
    }
  }

  const stats: StreamStats = {
    chunks: chunks.length,
    steps: scan.startStepCount,
    toolCalls: scan.lifecycles.length,
    textParts: scan.textPartKeys.size,
    unknownChunks: 0,
  };
  return { valid: violations.length === 0, violations, stats };
}
