import { describe, expect, it } from 'bun:test';

import type { MockStreamOptions } from '../../src/adapters/mock';
import { mockSourceEvents, mockStream } from '../../src/adapters/mock';
import type { UiMessageChunk } from '../../src/core/chunks';
import { checkCompleteness } from '../../src/core/completeness/differ';
import type { SourceToolEvent } from '../../src/core/completeness/expectations';
import { deriveExpectations } from '../../src/core/completeness/expectations';

const TOOL_NAMES = ['get_weather', 'get_time', 'search_web', 'read_file', 'send_email'];

const BASE: MockStreamOptions = {
  steps: 2,
  toolsPerStep: 2,
  textPartsPerStep: 2,
  deltasPerTool: 3,
  seed: 42,
  includeStart: true,
};

function opts(overrides: Partial<MockStreamOptions>): MockStreamOptions {
  return { ...BASE, ...overrides };
}

function typesOf(chunks: readonly UiMessageChunk[]): string[] {
  return chunks.map((chunk) => chunk.type);
}

function toolInputStarts(chunks: readonly UiMessageChunk[]) {
  return chunks.filter(
    (chunk): chunk is UiMessageChunk & { type: 'tool-input-start' } =>
      chunk.type === 'tool-input-start',
  );
}

function textDeltaPayloads(chunks: readonly UiMessageChunk[]): string[] {
  return chunks.flatMap((chunk) =>
    chunk.type === 'text-delta' && typeof chunk.delta === 'string' ? [chunk.delta] : [],
  );
}

function inputTextDeltas(chunks: readonly UiMessageChunk[], toolCallId: string): string[] {
  return chunks.flatMap((chunk) =>
    chunk.type === 'tool-input-delta' &&
    chunk.toolCallId === toolCallId &&
    typeof chunk.inputTextDelta === 'string'
      ? [chunk.inputTextDelta]
      : [],
  );
}

function toolAvailable(chunks: readonly UiMessageChunk[], toolCallId: string) {
  return chunks.find(
    (chunk): chunk is UiMessageChunk & { type: 'tool-input-available' } =>
      chunk.type === 'tool-input-available' && chunk.toolCallId === toolCallId,
  );
}

function toolOutput(chunks: readonly UiMessageChunk[], toolCallId: string) {
  return chunks.find(
    (chunk): chunk is UiMessageChunk & { type: 'tool-output-available' } =>
      chunk.type === 'tool-output-available' && chunk.toolCallId === toolCallId,
  );
}

describe('mockStream', () => {
  describe('determinism', () => {
    it('produces deep-equal streams of equal length for identical options', () => {
      const first = mockStream(BASE);
      const second = mockStream({ ...BASE });
      expect(first.length).toBe(second.length);
      expect(first).toEqual(second);
    });

    it('reproduces a stream exactly even when other streams are generated in between', () => {
      const first = mockStream(opts({ seed: 7 }));
      mockStream(opts({ seed: 99, steps: 4 }));
      mockStream(opts({ seed: 7, deltasPerTool: 0, includeStart: false }));
      const third = mockStream(opts({ seed: 7 }));
      expect(first.length).toBe(third.length);
      expect(first).toEqual(third);
    });

    it('draws different payload text for different seeds', () => {
      const withSeedOne = textDeltaPayloads(mockStream(opts({ seed: 1 }))).join(' | ');
      const withSeedTwo = textDeltaPayloads(mockStream(opts({ seed: 2 }))).join(' | ');
      expect(withSeedOne).not.toBe(withSeedTwo);
    });
  });

  describe('ids and naming', () => {
    it('derives toolCallIds as call_<step>_<index> in step and tool order', () => {
      const chunks = mockStream(opts({ steps: 2, toolsPerStep: 2 }));
      expect(toolInputStarts(chunks).map((chunk) => chunk.toolCallId)).toStrictEqual([
        'call_1_1',
        'call_1_2',
        'call_2_1',
        'call_2_2',
      ]);
    });

    it('derives text part ids as text_<step>_<part>', () => {
      const chunks = mockStream(opts({ steps: 1, textPartsPerStep: 2 }));
      const ids = chunks
        .filter((chunk) => chunk.type === 'text-start')
        .map((chunk) => (chunk.type === 'text-start' ? chunk.id : ''));
      expect(ids).toStrictEqual(['text_1_1', 'text_1_2']);
    });

    it('stamps the start chunk with messageId mock-<seed>', () => {
      const chunks = mockStream(opts({ seed: 4242 }));
      expect(chunks[0]).toStrictEqual({ type: 'start', messageId: 'mock-4242' });
    });

    it('uses only the fixed tool name set, consistently within a lifecycle', () => {
      const chunks = mockStream(BASE);
      for (const start of toolInputStarts(chunks)) {
        if (start.toolName === undefined) {
          throw new Error('expected the mock tool-input-start to carry a toolName');
        }
        expect(TOOL_NAMES).toContain(start.toolName);
        const available = toolAvailable(chunks, start.toolCallId);
        expect(available?.toolName).toBe(start.toolName);
      }
    });
  });

  describe('stream shape', () => {
    it('emits the documented chunk-type sequence per step', () => {
      const chunks = mockStream(
        opts({ steps: 1, toolsPerStep: 1, textPartsPerStep: 1, deltasPerTool: 2 }),
      );
      expect(typesOf(chunks)).toStrictEqual([
        'start',
        'start-step',
        'text-start',
        'text-delta',
        'text-end',
        'tool-input-start',
        'tool-input-delta',
        'tool-input-delta',
        'tool-input-available',
        'tool-output-available',
        'finish-step',
        'finish',
      ]);
    });

    it('emits start and finish only for zero steps', () => {
      expect(mockStream(opts({ steps: 0 }))).toStrictEqual([
        { type: 'start', messageId: 'mock-42' },
        { type: 'finish', finishReason: 'stop' },
      ]);
      expect(mockStream(opts({ steps: 0, includeStart: false }))).toStrictEqual([
        { type: 'finish', finishReason: 'stop' },
      ]);
    });

    it('omits the leading start chunk when includeStart is false (INV-10 shape)', () => {
      const chunks = mockStream(opts({ includeStart: false }));
      expect(chunks[0]?.type).toBe('start-step');
      expect(typesOf(chunks)).not.toContain('start');
      expect(chunks.at(-1)?.type).toBe('finish');
    });

    it('omits text or tool chunks when the per-step counts are zero', () => {
      const chunks = mockStream(opts({ steps: 1, toolsPerStep: 0, textPartsPerStep: 0 }));
      expect(typesOf(chunks)).toStrictEqual(['start', 'start-step', 'finish-step', 'finish']);
    });
  });

  describe('input deltas', () => {
    it('emits no tool-input-delta chunks when deltasPerTool is 0', () => {
      const chunks = mockStream(opts({ deltasPerTool: 0 }));
      expect(typesOf(chunks)).not.toContain('tool-input-delta');
      expect(toolAvailable(chunks, 'call_1_1')).toBeDefined();
    });

    it('emits exactly deltasPerTool fragments for counts up to 4', () => {
      // The serialized input JSON is never shorter than the fragment count in
      // this range, so splitEvenly can still honor the requested parts.
      for (const deltasPerTool of [1, 2, 3, 4]) {
        const chunks = mockStream(opts({ steps: 1, toolsPerStep: 1, deltasPerTool }));
        expect(inputTextDeltas(chunks, 'call_1_1')).toHaveLength(deltasPerTool);
      }
    });

    it('may emit fewer fragments than requested when the input JSON is shorter', () => {
      const chunks = mockStream(opts({ steps: 1, toolsPerStep: 1, deltasPerTool: 40 }));
      const deltas = inputTextDeltas(chunks, 'call_1_1');
      expect(deltas.length).toBeGreaterThan(0);
      expect(deltas.length).toBeLessThan(40);
    });

    it('concatenates the input deltas back into the available input JSON', () => {
      const chunks = mockStream(opts({ steps: 2, toolsPerStep: 2, deltasPerTool: 4 }));
      for (const [step, tool] of [
        [1, 1],
        [1, 2],
        [2, 1],
        [2, 2],
      ] as const) {
        const toolCallId = `call_${step}_${tool}`;
        const available = toolAvailable(chunks, toolCallId);
        expect(available?.input).toStrictEqual({ step, tool, seed: BASE.seed });
        expect(inputTextDeltas(chunks, toolCallId).join('')).toBe(JSON.stringify(available?.input));
      }
    });

    it('delivers exact input and output payloads for a tool lifecycle', () => {
      const chunks = mockStream(opts({ steps: 1, toolsPerStep: 1 }));
      expect(toolAvailable(chunks, 'call_1_1')?.input).toStrictEqual({
        step: 1,
        tool: 1,
        seed: BASE.seed,
      });
      expect(toolOutput(chunks, 'call_1_1')?.output).toStrictEqual({
        step: 1,
        tool: 1,
        seed: BASE.seed,
        ok: true,
      });
    });

    it('always draws non-empty multi-word text deltas', () => {
      for (const delta of textDeltaPayloads(mockStream(BASE))) {
        expect(delta.includes(' ')).toBe(true);
      }
    });
  });
});

describe('mockSourceEvents', () => {
  it('emits an on_tool_start / on_tool_end pair per tool in step order', () => {
    const events = mockSourceEvents(opts({ steps: 2, toolsPerStep: 1 }));
    expect(events.map((event) => [event.type, event.step, event.toolCallId])).toStrictEqual([
      ['on_tool_start', 1, 'call_1_1'],
      ['on_tool_end', 1, 'call_1_1'],
      ['on_tool_start', 2, 'call_2_1'],
      ['on_tool_end', 2, 'call_2_1'],
    ]);
    for (const event of events) {
      expect(TOOL_NAMES).toContain(event.toolName);
    }
  });

  it('names tools exactly as mockStream does for the same (seed, step, index)', () => {
    const chunks = mockStream(BASE);
    const events = mockSourceEvents(BASE);
    for (const event of events) {
      if (event.type !== 'on_tool_start') {
        continue;
      }
      const matching = toolInputStarts(chunks).find(
        (chunk) => chunk.toolCallId === event.toolCallId,
      );
      expect(matching?.toolName).toBe(event.toolName);
    }
  });

  it('ignores the stream-only options (signature parity, not behavior)', () => {
    const streamShaped = mockSourceEvents(
      opts({ textPartsPerStep: 5, deltasPerTool: 4, includeStart: true }),
    );
    const minimal = mockSourceEvents(
      opts({ textPartsPerStep: 0, deltasPerTool: 0, includeStart: false }),
    );
    expect(streamShaped).toEqual(minimal);
  });

  it('is itself deterministic for identical options', () => {
    expect(mockSourceEvents(BASE)).toEqual(mockSourceEvents({ ...BASE }));
  });
});

describe('round-trip invariant: mockStream against deriveExpectations(mockSourceEvents)', () => {
  const combos: MockStreamOptions[] = [
    {
      steps: 3,
      toolsPerStep: 2,
      textPartsPerStep: 2,
      deltasPerTool: 3,
      seed: 42,
      includeStart: true,
    },
    {
      steps: 1,
      toolsPerStep: 1,
      textPartsPerStep: 0,
      deltasPerTool: 0,
      seed: 7,
      includeStart: false,
    },
    {
      steps: 2,
      toolsPerStep: 0,
      textPartsPerStep: 1,
      deltasPerTool: 2,
      seed: 99,
      includeStart: true,
    },
    {
      steps: 0,
      toolsPerStep: 2,
      textPartsPerStep: 2,
      deltasPerTool: 4,
      seed: 1,
      includeStart: true,
    },
    {
      steps: 2,
      toolsPerStep: 1,
      textPartsPerStep: 3,
      deltasPerTool: 4,
      seed: 123456,
      includeStart: false,
    },
  ];

  for (const combo of combos) {
    it(`holds for seed ${combo.seed} (${combo.steps} steps, ${combo.toolsPerStep} tools/step, includeStart ${combo.includeStart})`, () => {
      const events: SourceToolEvent[] = mockSourceEvents(combo);
      const expected = deriveExpectations(events);
      expect(expected.ok).toBe(true);
      if (!expected.ok) {
        throw new Error(expected.error);
      }
      const report = checkCompleteness(mockStream(combo), expected.value);
      expect(report.valid).toBe(true);
      expect(report.violations).toStrictEqual([]);
      expect(report.stats.toolCalls).toBe(combo.steps * combo.toolsPerStep);
      expect(report.stats.steps).toBe(combo.steps);
    });
  }
});
