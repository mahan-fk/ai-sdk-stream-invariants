// Completeness oracle, source side: derive the tool lifecycles a UI message
// stream MUST contain from the tool events an agent framework emitted
// (LangGraph-style on_tool_start / on_tool_end). Lifecycle identity is
// (step, toolCallId): vercel/ai#18831 is toolCallId reuse ACROSS steps, so a
// reused id in a later step is a second, legitimate lifecycle, while duplicate
// starts for the same (step, toolCallId) collapse into one expectation.

import type { Result } from '../types';

export interface SourceToolEvent {
  type: 'on_tool_start' | 'on_tool_end';
  step: number;
  toolCallId: string;
  toolName: string;
}

export interface ToolLifecycleExpectation {
  step: number;
  toolCallId: string;
  toolName: string;
  hasOutput: boolean;
}

function scopedKey(step: number, toolCallId: string): string {
  return `${step}\u0000${toolCallId}`;
}

function describeEventProblem(event: SourceToolEvent): string | null {
  if (typeof event !== 'object' || event === null) {
    return 'event is not an object';
  }
  if (event.type !== 'on_tool_start' && event.type !== 'on_tool_end') {
    return `unknown source event type ${JSON.stringify(event.type)}`;
  }
  if (typeof event.step !== 'number' || !Number.isFinite(event.step)) {
    return 'step is not a finite number';
  }
  if (typeof event.toolCallId !== 'string') {
    return 'toolCallId is not a string';
  }
  if (typeof event.toolName !== 'string') {
    return 'toolName is not a string';
  }
  return null;
}

/**
 * Pair on_tool_start / on_tool_end events by toolCallId and derive one
 * lifecycle expectation per (step, toolCallId).
 *
 * Pairing rule: an on_tool_end closes the most recent still-open
 * on_tool_start with the same toolCallId, preferring an open start in the
 * same step (so vercel/ai#18831-style reuse across steps pairs each step's
 * start with its own end). Duplicate starts for the same (step, toolCallId)
 * are legal and collapse into a single expectation. An on_tool_end with no
 * open on_tool_start for its toolCallId, and any structurally malformed
 * event (events may come straight from parsed JSONL), are error results.
 *
 * @returns the expectations in first-appearance order, or an error message
 *   naming the offending index or toolCallId.
 */
export function deriveExpectations(
  events: readonly SourceToolEvent[],
): Result<ToolLifecycleExpectation[], string> {
  for (const [index, event] of events.entries()) {
    const problem = describeEventProblem(event);
    if (problem !== null) {
      return { ok: false, error: `source event at index ${index}: ${problem}` };
    }
  }

  const lifecycles = new Map<string, ToolLifecycleExpectation>();
  const openStarts = new Map<string, { step: number; toolName: string }[]>();

  for (const event of events) {
    if (event.type === 'on_tool_start') {
      const key = scopedKey(event.step, event.toolCallId);
      if (!lifecycles.has(key)) {
        lifecycles.set(key, {
          step: event.step,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          hasOutput: false,
        });
      }
      const stack = openStarts.get(event.toolCallId) ?? [];
      stack.push({ step: event.step, toolName: event.toolName });
      openStarts.set(event.toolCallId, stack);
      continue;
    }

    const stack = openStarts.get(event.toolCallId) ?? [];
    let matched: { step: number; toolName: string } | undefined;
    const sameStepIndex = stack.findLastIndex((open) => open.step === event.step);
    if (sameStepIndex >= 0) {
      matched = stack.splice(sameStepIndex, 1)[0];
    }
    if (matched === undefined) {
      matched = stack.pop();
    }
    if (matched === undefined) {
      return {
        ok: false,
        error: `on_tool_end for toolCallId "${event.toolCallId}" (step ${event.step}) has no matching on_tool_start`,
      };
    }
    const lifecycle = lifecycles.get(scopedKey(matched.step, event.toolCallId));
    if (lifecycle !== undefined) {
      lifecycle.hasOutput = true;
    }
  }

  return { ok: true, value: [...lifecycles.values()] };
}
