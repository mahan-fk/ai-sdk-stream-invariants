import { describe, expect, it } from 'bun:test';

import type {
  SourceToolEvent,
  ToolLifecycleExpectation,
} from '../../src/core/completeness/expectations';
import { deriveExpectations } from '../../src/core/completeness/expectations';

// Events may come straight from parsed JSONL, so the fixture set deliberately
// contains structurally invalid values; a single cast keeps each case readable.
function asEvent(value: unknown): SourceToolEvent {
  return value as SourceToolEvent;
}

function start(step: number, toolCallId: string, toolName = 'get_weather'): SourceToolEvent {
  return { type: 'on_tool_start', step, toolCallId, toolName };
}

function end(step: number, toolCallId: string, toolName = 'get_weather'): SourceToolEvent {
  return { type: 'on_tool_end', step, toolCallId, toolName };
}

function expectOk(events: readonly SourceToolEvent[]): ToolLifecycleExpectation[] {
  const result = deriveExpectations(events);
  if (!result.ok) {
    throw new Error(`expected an ok result, got: ${result.error}`);
  }
  return result.value;
}

describe('deriveExpectations', () => {
  describe('structural validation', () => {
    it('accepts an empty event list', () => {
      expect(deriveExpectations([])).toStrictEqual({ ok: true, value: [] });
    });

    it('rejects a non-object event, naming its index', () => {
      for (const bad of [null, undefined, 42, 'on_tool_start', true]) {
        expect(deriveExpectations([start(1, 'call_1'), asEvent(bad)])).toStrictEqual({
          ok: false,
          error: 'source event at index 1: event is not an object',
        });
      }
    });

    it('rejects an unknown event type, quoting the discriminator', () => {
      const result = deriveExpectations([
        asEvent({ type: 'on_tool_pause', step: 1, toolCallId: 'call_1', toolName: 'n' }),
      ]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 0: unknown source event type "on_tool_pause"',
      });
    });

    it('treats a missing or non-string discriminator as an unknown type', () => {
      const cases: Array<[SourceToolEvent, string]> = [
        [asEvent({ step: 1, toolCallId: 'call_1', toolName: 'n' }), 'undefined'],
        [asEvent([]), 'undefined'],
        [asEvent({ type: 7, step: 1, toolCallId: 'call_1', toolName: 'n' }), '7'],
        [asEvent({ type: null, step: 1, toolCallId: 'call_1', toolName: 'n' }), 'null'],
      ];
      for (const [bad, type] of cases) {
        expect(deriveExpectations([bad])).toStrictEqual({
          ok: false,
          error: `source event at index 0: unknown source event type ${type}`,
        });
      }
    });

    it('rejects a step that is not a finite number', () => {
      for (const badStep of ['one', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        const result = deriveExpectations([asEvent({ ...start(1, 'call_1'), step: badStep })]);
        expect(result).toStrictEqual({
          ok: false,
          error: 'source event at index 0: step is not a finite number',
        });
      }
    });

    it('rejects a non-string toolCallId', () => {
      const result = deriveExpectations([asEvent({ ...start(1, 'call_1'), toolCallId: 42 })]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 0: toolCallId is not a string',
      });
    });

    it('rejects a non-string toolName', () => {
      const result = deriveExpectations([asEvent({ ...start(1, 'call_1'), toolName: null })]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 0: toolName is not a string',
      });
    });

    it('checks type before step and toolCallId within one event', () => {
      const result = deriveExpectations([
        asEvent({ type: 'on_tool_pause', step: 'one', toolCallId: 42 }),
      ]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 0: unknown source event type "on_tool_pause"',
      });
    });

    it('checks step before toolCallId and toolName within one event', () => {
      const bad = asEvent({ ...start(1, 'call_1'), step: 'one', toolName: 7 });
      const result = deriveExpectations([bad]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 0: step is not a finite number',
      });
    });

    it('validates every event before pairing, so a later malformed event wins over an earlier orphan end', () => {
      const result = deriveExpectations([end(1, 'orphan'), asEvent(null)]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'source event at index 1: event is not an object',
      });
    });
  });

  describe('pairing', () => {
    it('rejects an on_tool_end with no open on_tool_start, naming id and step', () => {
      expect(deriveExpectations([end(3, 'call_z')])).toStrictEqual({
        ok: false,
        error: 'on_tool_end for toolCallId "call_z" (step 3) has no matching on_tool_start',
      });
    });

    it('rejects a second end for a start that was already closed', () => {
      const result = deriveExpectations([start(1, 'call_1'), end(1, 'call_1'), end(1, 'call_1')]);
      expect(result).toStrictEqual({
        ok: false,
        error: 'on_tool_end for toolCallId "call_1" (step 1) has no matching on_tool_start',
      });
    });

    it('pairs a start and end of the same (step, toolCallId) into one expectation with output', () => {
      expect(expectOk([start(1, 'call_1', 'n1'), end(1, 'call_1')])).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'n1', hasOutput: true },
      ]);
    });

    it('leaves hasOutput false for a start that never received its end', () => {
      expect(expectOk([start(2, 'call_b', 'n2')])).toStrictEqual([
        { step: 2, toolCallId: 'call_b', toolName: 'n2', hasOutput: false },
      ]);
    });

    it('treats the same toolCallId in two steps as two legitimate lifecycles (vercel/ai#18831)', () => {
      const events = [
        start(1, 'call_reused'),
        end(1, 'call_reused'),
        start(2, 'call_reused'),
        end(2, 'call_reused'),
      ];
      expect(expectOk(events)).toStrictEqual([
        { step: 1, toolCallId: 'call_reused', toolName: 'get_weather', hasOutput: true },
        { step: 2, toolCallId: 'call_reused', toolName: 'get_weather', hasOutput: true },
      ]);
    });

    it('falls back to the most recent open start in another step when the end step has none', () => {
      expect(expectOk([start(1, 'call_1'), end(2, 'call_1')])).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'get_weather', hasOutput: true },
      ]);
    });

    it('prefers a same-step open start over a more recent start in another step', () => {
      const result = expectOk([start(1, 'call_1'), start(2, 'call_1'), end(1, 'call_1')]);
      expect(result).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'get_weather', hasOutput: true },
        { step: 2, toolCallId: 'call_1', toolName: 'get_weather', hasOutput: false },
      ]);
    });

    it('closes the other step open start once the same-step one is spent', () => {
      const events = [start(1, 'call_1'), start(2, 'call_1'), end(1, 'call_1'), end(1, 'call_1')];
      const result = expectOk(events);
      expect(result).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'get_weather', hasOutput: true },
        { step: 2, toolCallId: 'call_1', toolName: 'get_weather', hasOutput: true },
      ]);
    });

    it('pairs interleaved toolCallIds independently', () => {
      const events = [start(1, 'call_a'), start(1, 'call_b'), end(1, 'call_b'), end(1, 'call_a')];
      expect(expectOk(events)).toStrictEqual([
        { step: 1, toolCallId: 'call_a', toolName: 'get_weather', hasOutput: true },
        { step: 1, toolCallId: 'call_b', toolName: 'get_weather', hasOutput: true },
      ]);
    });

    it('collapses duplicate starts for the same (step, toolCallId), keeping the first toolName', () => {
      expect(expectOk([start(1, 'call_1', 'first'), start(1, 'call_1', 'second')])).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'first', hasOutput: false },
      ]);
    });

    it('marks the collapsed duplicate expectation as having output when any start is closed', () => {
      const events = [start(1, 'call_1', 'first'), start(1, 'call_1', 'second'), end(1, 'call_1')];
      expect(expectOk(events)).toStrictEqual([
        { step: 1, toolCallId: 'call_1', toolName: 'first', hasOutput: true },
      ]);
    });
  });

  describe('ordering', () => {
    it('returns expectations in first-appearance order, not step order', () => {
      const result = expectOk([
        start(3, 'call_c'),
        start(1, 'call_a'),
        start(2, 'call_b'),
        end(1, 'call_a'),
      ]);
      expect(result.map((item) => [item.step, item.toolCallId])).toStrictEqual([
        [3, 'call_c'],
        [1, 'call_a'],
        [2, 'call_b'],
      ]);
    });

    it('never creates or reorders entries from on_tool_end events', () => {
      const result = expectOk([start(1, 'call_a'), start(1, 'call_b'), end(1, 'call_b')]);
      expect(result).toStrictEqual([
        { step: 1, toolCallId: 'call_a', toolName: 'get_weather', hasOutput: false },
        { step: 1, toolCallId: 'call_b', toolName: 'get_weather', hasOutput: true },
      ]);
    });
  });
});
