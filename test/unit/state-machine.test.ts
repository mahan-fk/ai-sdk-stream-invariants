import { describe, expect, test } from 'bun:test';
import type { UiMessageChunk } from '../../src/core/chunks';
import { UiStreamStateMachine } from '../../src/core/invariants/state-machine';
import type { Violation } from '../../src/core/types';

interface ViolationSummary {
  code: string;
  chunkIndex: number;
  step: number | null;
  toolCallId: string | null;
}

function summarize(violations: readonly Violation[]): ViolationSummary[] {
  return violations.map((violation) => ({
    code: violation.code,
    chunkIndex: violation.chunkIndex,
    step: violation.step ?? null,
    toolCallId: violation.toolCallId ?? null,
  }));
}

function drive(chunks: readonly UiMessageChunk[]): {
  machine: UiStreamStateMachine;
  violations: Violation[];
} {
  const machine = new UiStreamStateMachine();
  const violations: Violation[] = [];
  chunks.forEach((chunk, chunkIndex) => {
    violations.push(...machine.feed(chunk, chunkIndex));
  });
  return { machine, violations };
}

// Steps are 1-based: the first start-step is step 1, and violations that fire before any
// start-step report step null (the implicit region before step 1).
describe('UiStreamStateMachine', () => {
  test('a fresh machine reports all-zero stats', () => {
    expect(new UiStreamStateMachine().getStats()).toEqual({ steps: 0, toolCalls: 0, textParts: 0 });
  });

  test('a lone start chunk feeds clean and drives no state', () => {
    const { machine, violations } = drive([{ type: 'start' }]);
    expect(violations).toEqual([]);
    expect(machine.getStats()).toEqual({ steps: 0, toolCalls: 0, textParts: 0 });
  });

  describe('INV-01 tool-output-before-input', () => {
    test('orphan tool-output-available before any start-step reports step null', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'tool-output-available', toolCallId: 'c', output: '42' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-01', chunkIndex: 1, step: null, toolCallId: 'c' },
      ]);
      // the orphan call still occupies a (step, toolCallId) slot in the stats
      expect(machine.getStats()).toEqual({ steps: 0, toolCalls: 1, textParts: 0 });
    });
  });

  describe('INV-02 tool-chunk-without-start', () => {
    test('emitted eagerly per delta; a later tool-input-start does not clear it', () => {
      // vercel/ai#18831: the offending delta is flagged the moment it arrives, so a start
      // that shows up afterwards cannot retroactively make the stream well-formed
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-delta', toolCallId: 'c1', inputTextDelta: '{"a":' },
        { type: 'tool-input-start', toolCallId: 'c1', toolName: 't' },
        { type: 'tool-input-delta', toolCallId: 'c1', inputTextDelta: '1}' },
        { type: 'tool-input-available', toolCallId: 'c1', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-02', chunkIndex: 2, step: 1, toolCallId: 'c1' },
      ]);
    });
  });

  describe('INV-03 tool-input-never-available', () => {
    test('open tool input at finish-step', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'finish-step' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-03', chunkIndex: 3, step: 1, toolCallId: 'c' },
      ]);
    });

    test('at a bare finish: INV-06 twice plus INV-03', () => {
      // no finish-step and an open step: one INV-06 per order breach, plus the open input
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 3, step: 1, toolCallId: null },
        { code: 'INV-06', chunkIndex: 3, step: 1, toolCallId: null },
        { code: 'INV-03', chunkIndex: 3, step: 1, toolCallId: 'c' },
      ]);
    });
  });

  describe('INV-04 duplicate-tool-input-start', () => {
    test('duplicate tool-input-start while the call is already open', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-04', chunkIndex: 3, step: 1, toolCallId: 'c' },
      ]);
      expect(machine.getStats().toolCalls).toBe(1);
    });

    test('duplicate tool-input-start after the call reached tool-input-available', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-04', chunkIndex: 4, step: 1, toolCallId: 'c' },
      ]);
    });
  });

  describe('INV-05 ancestor-tool-resurrected', () => {
    test('a closed call replayed with identical input in a later step is a violation', () => {
      // vercel/ai#11415: the call closed at step 1, so the step-2 tool-input-available with the
      // identical input is a resurrection of the ancestor
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: {} },
        { type: 'tool-output-available', toolCallId: 'a', output: 'ok' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: {} },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-05', chunkIndex: 8, step: 2, toolCallId: 'a' },
      ]);
      expect(violations[0]?.message).toContain('already closed at step 1');
      // one toolCallId, two (step, toolCallId) keys -> two counted tool calls
      expect(machine.getStats().toolCalls).toBe(2);
    });

    test('a reused toolCallId with fresh input in a later step is a new invocation', () => {
      // vercel/ai#18831: reuse is only a resurrection when the input is identical; a reused
      // provider toolCallId re-opened with new arguments is a legitimate second invocation
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 'write_column' },
        {
          type: 'tool-input-available',
          toolCallId: 'a',
          toolName: 'write_column',
          input: { col: 1 },
        },
        { type: 'tool-output-available', toolCallId: 'a', output: 'ok' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 'deploy_creatives' },
        {
          type: 'tool-input-available',
          toolCallId: 'a',
          toolName: 'deploy_creatives',
          input: { col: 2 },
        },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(violations).toEqual([]);
    });

    test('a call that output without input-available has no replay signature', () => {
      // only tool-input-available records an input signature, so a call that went straight to
      // output cannot be recognized as a replay: the step-2 tool-input-available is a new call
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-output-available', toolCallId: 'a', output: 'ok' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: 'a' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-01', chunkIndex: 2, step: 1, toolCallId: 'a' },
        { code: 'INV-02', chunkIndex: 5, step: 2, toolCallId: 'a' },
      ]);
    });

    test('an unserializable input never matches a replay and does not crash the machine', () => {
      // a circular payload has no JSON signature, so replay detection is skipped instead of
      // throwing on hostile input
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: circular },
        { type: 'tool-output-available', toolCallId: 'a', output: 'ok' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: circular },
      ]);
      expect(violations).toEqual([]);
    });

    test('a second output in the same step is not a resurrection', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: {} },
        { type: 'tool-output-available', toolCallId: 'a', output: 'ok' },
        { type: 'tool-output-available', toolCallId: 'a', output: 'again' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(violations).toEqual([]);
    });
  });

  describe('INV-06 step-not-closed-finish-order', () => {
    test('finish while a later step is still open (the earlier step was closed)', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 4, step: 2, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('step(s) 2 were still open');
    });

    test('finish with two abandoned steps lists them in order', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'start-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 3, step: 2, toolCallId: null },
        { code: 'INV-06', chunkIndex: 3, step: 2, toolCallId: null },
      ]);
      expect(violations[1]?.message).toContain('step(s) 1, 2 were still open');
    });

    test('a reasoning part open in an abandoned step is not listed by a later finish-step', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'reasoning-start', id: 'r0' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      // finish-step closes step 2 only; the still-open step 1 is caught at finish instead
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 5, step: 2, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('step(s) 1 were still open');
    });

    test('finish emitted twice', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 4, step: 1, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('more than once');
    });

    test('a chunk after finish is only INV-06 when start was seen; no further state runs', () => {
      // a bare tool-output-available would be INV-01 if the machine still processed chunks;
      // finish terminates the stream exactly like error does
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 4, step: 1, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('after the finish chunk');
    });

    test('finish-first stream: a follower gets the after-finish INV-06 plus INV-10', () => {
      const { violations } = drive([
        { type: 'finish' },
        { type: 'text-delta', id: 't0', delta: 'late' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-10', chunkIndex: 0, step: null, toolCallId: null },
        { code: 'INV-06', chunkIndex: 0, step: null, toolCallId: null },
        { code: 'INV-06', chunkIndex: 1, step: null, toolCallId: null },
        { code: 'INV-10', chunkIndex: 1, step: null, toolCallId: null },
      ]);
    });

    test('finish before any finish-step (no start-step at all)', () => {
      const { violations } = drive([{ type: 'start' }, { type: 'finish' }]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 1, step: null, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('before any finish-step');
    });

    test('finish-step with open text and reasoning parts', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't0' },
        { type: 'reasoning-start', id: 'r0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-06', chunkIndex: 4, step: 1, toolCallId: null },
      ]);
      expect(violations[0]?.message).toContain('"t0"');
      expect(violations[0]?.message).toContain('"r0"');
      // reasoning parts are not counted as text parts
      expect(machine.getStats().textParts).toBe(1);
    });
  });

  describe('INV-07 chunks-after-error', () => {
    test('a chunk after error is only INV-07 when start was seen; no further state runs', () => {
      // a bare tool-output-available would be INV-01 if the machine still processed chunks;
      // after error the early return skips every other invariant
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'error', errorText: 'boom' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-07', chunkIndex: 3, step: null, toolCallId: null },
      ]);
    });

    test('error-first stream: followers get INV-07 plus INV-10, a start gets INV-07 alone', () => {
      const { violations } = drive([
        { type: 'error', errorText: 'boom' },
        { type: 'text-delta', id: 't0', delta: 'late' },
        { type: 'start' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-10', chunkIndex: 0, step: null, toolCallId: null },
        { code: 'INV-07', chunkIndex: 1, step: null, toolCallId: null },
        { code: 'INV-10', chunkIndex: 1, step: null, toolCallId: null },
        { code: 'INV-07', chunkIndex: 2, step: null, toolCallId: null },
      ]);
    });
  });

  describe('INV-08 text-delta-outside-text', () => {
    test('text-delta without an open text-start', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-delta', id: 't0', delta: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-08', chunkIndex: 2, step: 1, toolCallId: null },
      ]);
    });

    test('text-end without an open text-start', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-end', id: 't0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-08', chunkIndex: 2, step: 1, toolCallId: null },
      ]);
    });

    test('text-start twice for the same id in one step', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't0' },
        { type: 'text-start', id: 't0' },
        { type: 'text-end', id: 't0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-08', chunkIndex: 3, step: 1, toolCallId: null },
      ]);
      // the duplicate open is not counted twice
      expect(machine.getStats().textParts).toBe(1);
    });

    test('the same text id in different steps is legal', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'a' },
        { type: 'text-end', id: 't' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'b' },
        { type: 'text-end', id: 't' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(violations).toEqual([]);
      expect(machine.getStats()).toEqual({ steps: 2, toolCalls: 0, textParts: 2 });
    });
  });

  describe('INV-09 tool-input-delta-after-available', () => {
    test('tool-input-delta after tool-input-available in the same step', () => {
      const { violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-input-delta', toolCallId: 'c', inputTextDelta: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-09', chunkIndex: 4, step: 1, toolCallId: 'c' },
      ]);
    });
  });

  describe('INV-10 chunk-before-start', () => {
    test('a start-step before the leading start chunk reports step null', () => {
      const { machine, violations } = drive([
        { type: 'start-step' },
        { type: 'start' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(summarize(violations)).toEqual([
        { code: 'INV-10', chunkIndex: 0, step: null, toolCallId: null },
      ]);
      expect(machine.getStats().steps).toBe(1);
    });
  });

  describe('stats', () => {
    test('tool calls are counted per (step, toolCallId), not per toolCallId', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(violations).toEqual([]);
      expect(machine.getStats()).toEqual({ steps: 2, toolCalls: 2, textParts: 0 });
    });

    test('two distinct toolCallIds in one step count as two calls', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'a', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'a', toolName: 't', input: {} },
        { type: 'tool-input-start', toolCallId: 'b', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'b', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(violations).toEqual([]);
      expect(machine.getStats()).toEqual({ steps: 1, toolCalls: 2, textParts: 0 });
    });

    test('steps counts start-step chunks; an abandoned step is only flagged at finish', () => {
      const { machine, violations } = drive([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'start-step' },
      ]);
      expect(violations).toEqual([]);
      expect(machine.getStats().steps).toBe(2);
    });
  });

  test('reasoning deltas and ends without an open reasoning-start are accepted', () => {
    // no invariant governs reasoning ordering, unlike text parts (INV-08)
    const { violations } = drive([
      { type: 'start' },
      { type: 'start-step' },
      { type: 'reasoning-delta', id: 'r0', delta: 'think' },
      { type: 'reasoning-end', id: 'r0' },
      { type: 'finish-step' },
      { type: 'finish' },
    ]);
    expect(violations).toEqual([]);
  });
});
