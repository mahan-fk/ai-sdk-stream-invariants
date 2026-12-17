import { describe, expect, test } from 'bun:test';
import type { UiMessageChunk } from '../../src/core/chunks';
import { checkStream } from '../../src/core/invariants/evaluator';
import type { CheckReport } from '../../src/core/types';

function codes(report: CheckReport): string[] {
  return report.violations.map((violation) => violation.code);
}

// vercel/ai#18831 fixed shape: the per-step tool-input-start for the reused call is emitted.
const FIXED_18831: UiMessageChunk[] = [
  { type: 'start' },
  { type: 'start-step' },
  { type: 'tool-input-start', toolCallId: 'call_reused', toolName: 'write_column' },
  { type: 'tool-input-delta', toolCallId: 'call_reused', inputTextDelta: '{"column":"first"}' },
  { type: 'tool-input-available', toolCallId: 'call_reused', toolName: 'write_column', input: {} },
  { type: 'finish-step' },
  { type: 'start-step' },
  { type: 'tool-input-start', toolCallId: 'call_reused', toolName: 'deploy_creatives' },
  { type: 'tool-input-delta', toolCallId: 'call_reused', inputTextDelta: '{"column":"second"}' },
  {
    type: 'tool-input-available',
    toolCallId: 'call_reused',
    toolName: 'deploy_creatives',
    input: {},
  },
  { type: 'finish-step' },
  { type: 'finish' },
];

describe('checkStream', () => {
  describe('INV-01 tool-output-before-input', () => {
    test('trigger: tool-output-available with no tool-input-start (vercel/ai#21548)', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-output-available', toolCallId: 'call_bare', output: '42' },
        { type: 'tool-input-start', toolCallId: 'call_bare', toolName: 'lookup' },
        { type: 'tool-input-available', toolCallId: 'call_bare', toolName: 'lookup', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-01']);
      expect(report.violations[0]?.chunkIndex).toBe(2);
      expect(report.violations[0]?.step).toBe(1);
      expect(report.violations[0]?.toolCallId).toBe('call_bare');
      expect(report.violations[0]?.issue).toBe('https://github.com/vercel/ai/issues/21548');
    });

    test('near-miss: tool-input-start emitted before the output passes', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'call_bare', toolName: 'lookup' },
        { type: 'tool-output-available', toolCallId: 'call_bare', output: '42' },
        { type: 'tool-input-available', toolCallId: 'call_bare', toolName: 'lookup', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });

    test('edge: orphan output before any start-step reports step null', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-01']);
      expect(report.violations[0]?.chunkIndex).toBe(1);
      expect(report.violations[0]?.step).toBe(null);
    });

    test('edge: tool-input-available before the output yields INV-02 only, never INV-01', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-02']);
    });
  });

  describe('INV-02 tool-chunk-without-start', () => {
    test('trigger: step-2 chunks for a reused call whose tool-input-start was suppressed (#18831)', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'call_reused', toolName: 'write_column' },
        {
          type: 'tool-input-delta',
          toolCallId: 'call_reused',
          inputTextDelta: '{"column":"first"}',
        },
        {
          type: 'tool-input-available',
          toolCallId: 'call_reused',
          toolName: 'write_column',
          input: {},
        },
        { type: 'finish-step' },
        { type: 'start-step' },
        {
          type: 'tool-input-delta',
          toolCallId: 'call_reused',
          inputTextDelta: '{"column":"second"}',
        },
        {
          type: 'tool-input-available',
          toolCallId: 'call_reused',
          toolName: 'deploy_creatives',
          input: {},
        },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-02', 'INV-02']);
      expect(report.violations.map((violation) => violation.chunkIndex)).toEqual([7, 8]);
      for (const violation of report.violations) {
        expect(violation.step).toBe(2);
        expect(violation.toolCallId).toBe('call_reused');
        expect(violation.issue).toBe('https://github.com/vercel/ai/issues/18831');
      }
    });

    test('near-miss: the suppressed per-step tool-input-start emitted (vercel/ai#18831 fixed)', () => {
      const report = checkStream(FIXED_18831);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });

    test('edge: a later tool-input-start does not clear the earlier INV-02', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-delta', toolCallId: 'c1', inputTextDelta: '{"a":' },
        { type: 'tool-input-start', toolCallId: 'c1', toolName: 't' },
        { type: 'tool-input-delta', toolCallId: 'c1', inputTextDelta: '1}' },
        { type: 'tool-input-available', toolCallId: 'c1', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-02']);
    });
  });

  describe('INV-03 tool-input-never-available', () => {
    test('trigger: tool-input-start never reaches tool-input-available before the step closes', () => {
      // stops at finish-step; the bare-finish shape is covered in state-machine.test.ts
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'finish-step' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-03']);
      expect(report.violations[0]?.chunkIndex).toBe(3);
      expect(report.violations[0]?.step).toBe(1);
      expect(report.violations[0]?.toolCallId).toBe('c');
    });

    test('near-miss: tool-input-error also concludes the input phase', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-error', toolCallId: 'c', toolName: 't', errorText: 'bad json' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });
  });

  describe('INV-04 duplicate-tool-input-start', () => {
    test('trigger: tool-input-start re-emitted after tool-input-available', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-04']);
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.step).toBe(1);
      expect(report.violations[0]?.issue).toBe(null);
    });

    test('near-miss: the same toolCallId in a new step needs a fresh tool-input-start', () => {
      const report = checkStream([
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
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });
  });

  describe('INV-05 ancestor-tool-resurrected', () => {
    test('trigger: a call closed in step 1 re-emitted in step 2 (vercel/ai#11415)', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'call_hist', toolName: 'lookup' },
        { type: 'tool-input-available', toolCallId: 'call_hist', toolName: 'lookup', input: {} },
        { type: 'tool-output-available', toolCallId: 'call_hist', output: 'ok' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'call_hist', toolName: 'lookup' },
        { type: 'tool-input-available', toolCallId: 'call_hist', toolName: 'lookup', input: {} },
        { type: 'tool-input-start', toolCallId: 'call_cur', toolName: 'lookup' },
        { type: 'tool-input-available', toolCallId: 'call_cur', toolName: 'lookup', input: {} },
        { type: 'tool-output-available', toolCallId: 'call_cur', output: 'ok' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-05']);
      // the replay is recognized on the step-2 tool-input-available: identical input to the
      // lifecycle that already closed at step 1
      expect(report.violations[0]?.chunkIndex).toBe(8);
      expect(report.violations[0]?.step).toBe(2);
      expect(report.violations[0]?.toolCallId).toBe('call_hist');
      expect(report.violations[0]?.issue).toBe('https://github.com/vercel/ai/issues/11415');
    });

    test('near-miss: reuse without earlier closure is legal (vercel/ai#18831 fixed shape)', () => {
      const report = checkStream(FIXED_18831);
      expect(report.valid).toBe(true);
      expect(codes(report)).toEqual([]);
    });

    test('edge: a call closed by tool-output-denied is a resurrection in a later step, no INV-03', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-output-denied', toolCallId: 'c' },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-05']);
      expect(report.violations[0]?.step).toBe(2);
      expect(report.violations[0]?.toolCallId).toBe('c');
    });

    test('edge: tool-output-error concludes the lifecycle without INV-03', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-output-error', toolCallId: 'c', errorText: 'tool crashed' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });
  });

  describe('INV-06 step-not-closed-finish-order', () => {
    test('trigger: finish while a step is open (and before any finish-step)', () => {
      const report = checkStream([{ type: 'start' }, { type: 'start-step' }, { type: 'finish' }]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-06', 'INV-06']);
      expect(report.violations[0]?.message).toContain('before any finish-step');
      expect(report.violations[1]?.message).toContain('step(s) 1 were still open');
    });

    test('trigger: finish emitted twice', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-06']);
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.message).toContain('more than once');
    });

    test('trigger: open text part at finish-step', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't0' },
        { type: 'text-delta', id: 't0', delta: 'hi' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-06']);
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.step).toBe(1);
      expect(report.violations[0]?.message).toContain('"t0"');
    });

    test('trigger: bare start/finish without steps', () => {
      const report = checkStream([{ type: 'start' }, { type: 'finish' }]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-06']);
      expect(report.violations[0]?.step).toBe(null);
    });

    test('trigger: a step abandoned by the next start-step is caught at finish', () => {
      // vercel/ai#22806-style reconstruction damage: step 1 is never closed, so the text-end
      // belonging to it lands in step 2 instead (INV-08) and finish reports the open step
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't0' },
        { type: 'start-step' },
        { type: 'text-end', id: 't0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-08', 'INV-06']);
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.step).toBe(2);
      expect(report.violations[1]?.chunkIndex).toBe(6);
      expect(report.violations[1]?.message).toContain('step(s) 1 were still open');
    });
  });

  describe('INV-07 chunks-after-error', () => {
    test('trigger: any chunk after error', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'error', errorText: 'boom' },
        { type: 'text-delta', id: 't0', delta: 'late' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-07']);
      expect(report.violations[0]?.chunkIndex).toBe(3);
    });
  });

  describe('INV-08 text-delta-outside-text', () => {
    test('trigger: text-delta without text-start', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-delta', id: 't0', delta: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-08']);
      expect(report.violations[0]?.chunkIndex).toBe(2);
      expect(report.violations[0]?.step).toBe(1);
    });

    test('trigger: text-start twice for the same id in one step (the stray end cascades)', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 't0' },
        { type: 'text-end', id: 't0' },
        { type: 'text-start', id: 't0' },
        { type: 'text-end', id: 't0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-08', 'INV-08']);
      expect(report.violations.map((violation) => violation.chunkIndex)).toEqual([4, 5]);
    });

    test('trigger: text-end without text-start', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-end', id: 't0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-08']);
      expect(report.violations[0]?.chunkIndex).toBe(2);
    });

    test('near-miss: the same text id in different steps is legal', () => {
      const report = checkStream([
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
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.textParts).toBe(2);
    });
  });

  describe('INV-09 tool-input-delta-after-available', () => {
    test('trigger: tool-input-delta after tool-input-available', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-input-delta', toolCallId: 'c', inputTextDelta: 'x' },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-09']);
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.step).toBe(1);
      expect(report.violations[0]?.toolCallId).toBe('c');
    });

    test('near-miss: deltas between tool-input-start and tool-input-available pass', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'c', toolName: 't' },
        { type: 'tool-input-delta', toolCallId: 'c', inputTextDelta: '{"a":1}' },
        { type: 'tool-input-available', toolCallId: 'c', toolName: 't', input: {} },
        { type: 'tool-output-available', toolCallId: 'c', output: 'x' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    });
  });

  describe('INV-10 chunk-before-start', () => {
    test('trigger: start-step before the leading start chunk', () => {
      const report = checkStream([
        { type: 'start-step' },
        { type: 'start' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-10']);
      expect(report.violations[0]?.chunkIndex).toBe(0);
      expect(report.violations[0]?.step).toBe(null);
    });

    test('edge: a leading unknown chunk is skipped before the machine feed, so no INV-10', () => {
      const report = checkStream([
        { type: 'teleport' },
        { type: 'start' },
        { type: 'finish-step' },
        { type: 'finish' },
      ] as UiMessageChunk[]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.unknownChunks).toBe(1);
    });
  });

  describe('INV-11 unknown-chunk-type', () => {
    const unknownStream = [
      { type: 'start' },
      { type: 'teleport' },
      { type: 'finish-step' },
      { type: 'finish' },
    ] as UiMessageChunk[];

    test('default: unknown chunks are counted and accepted', () => {
      const report = checkStream(unknownStream);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.unknownChunks).toBe(1);
      expect(report.stats.chunks).toBe(4);
    });

    test('strict: an unknown discriminator is an INV-11 violation', () => {
      const report = checkStream(unknownStream, { strictUnknown: true });
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-11']);
      expect(report.violations[0]?.message).toBe(
        'unknown or malformed chunk at index 1: type "teleport"',
      );
      expect(report.violations[0]?.chunkIndex).toBe(1);
      expect(report.violations[0]?.step).toBe(null);
      expect(report.violations[0]?.toolCallId).toBe(null);
      expect(report.violations[0]?.issue).toBe(null);
    });

    test('strict: a null chunk reports "not an object"', () => {
      const report = checkStream([null] as unknown as UiMessageChunk[], { strictUnknown: true });
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-11']);
      expect(report.violations[0]?.message).toBe(
        'unknown or malformed chunk at index 0: not an object',
      );
      expect(report.stats.unknownChunks).toBe(1);
    });

    test('strict: an object without a type reports "missing type discriminator"', () => {
      const report = checkStream(
        [{ type: 'start' }, { payload: 'nope' }] as unknown as UiMessageChunk[],
        { strictUnknown: true },
      );
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-11']);
      expect(report.violations[0]?.message).toBe(
        'unknown or malformed chunk at index 1: missing type discriminator',
      );
    });

    test('strictUnknown: false behaves like the default', () => {
      const report = checkStream(unknownStream, { strictUnknown: false });
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.unknownChunks).toBe(1);
    });

    test('malformed chunks never throw and are all counted as unknown', () => {
      const report = checkStream([{ type: 'start' }, null, 42, 'x'] as unknown as UiMessageChunk[]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.unknownChunks).toBe(3);
    });
  });

  describe('well-formed streams pass the validity oracle', () => {
    test('vercel/ai#21146: a values-only stream (tool calls dropped) is well-formed', () => {
      // validity only; completeness is a separate oracle
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'text-start', id: 'text-0' },
        { type: 'text-delta', id: 'text-0', delta: 'Done.' },
        { type: 'text-end', id: 'text-0' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.stats.textParts).toBe(1);
    });

    test('vercel/ai#22806: empty steps with proper delimiters pass', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.stats.steps).toBe(1);
    });

    test('pass-through chunks are accepted and drive no state', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'data-weather', data: { temp: 21 } },
        { type: 'raw', value: 'provider-bytes' },
        { type: 'source-url', sourceId: 's1', url: 'https://example.com' },
        { type: 'file', url: 'https://example.com/f.png', mediaType: 'image/png' },
        { type: 'message-metadata' },
        { type: 'abort' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.stats.unknownChunks).toBe(0);
      expect(report.stats.steps).toBe(1);
      expect(report.stats.toolCalls).toBe(0);
      expect(report.stats.textParts).toBe(0);
    });

    test('tool-approval-request is accepted and opens no tool call', () => {
      const report = checkStream([
        { type: 'start' },
        { type: 'start-step' },
        { type: 'tool-approval-request', approvalId: 'appr-1', toolCallId: 'c' },
        { type: 'finish-step' },
        { type: 'finish' },
      ]);
      expect(report.valid).toBe(true);
      expect(report.stats.toolCalls).toBe(0);
    });
  });

  describe('edges', () => {
    test('empty stream is valid with all-zero stats', () => {
      const report = checkStream([]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats).toEqual({
        chunks: 0,
        steps: 0,
        toolCalls: 0,
        textParts: 0,
        unknownChunks: 0,
      });
    });

    test('single start chunk is valid', () => {
      const report = checkStream([{ type: 'start' }]);
      expect(report.valid).toBe(true);
      expect(report.stats).toEqual({
        chunks: 1,
        steps: 0,
        toolCalls: 0,
        textParts: 0,
        unknownChunks: 0,
      });
    });

    test('lone finish chunk is flagged for missing start and missing finish-step', () => {
      const report = checkStream([{ type: 'finish' }]);
      expect(report.valid).toBe(false);
      expect(codes(report)).toEqual(['INV-10', 'INV-06']);
    });
  });

  describe('stats', () => {
    test('fixed vercel/ai#18831 stream: 12 chunks, 2 steps, 2 tool calls, no text parts', () => {
      const report = checkStream(FIXED_18831);
      expect(report.valid).toBe(true);
      expect(report.stats).toEqual({
        chunks: 12,
        steps: 2,
        toolCalls: 2,
        textParts: 0,
        unknownChunks: 0,
      });
    });
  });
});
