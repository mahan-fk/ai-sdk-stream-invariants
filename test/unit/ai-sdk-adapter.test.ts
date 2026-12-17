import { describe, expect, it } from 'bun:test';

import { coerceAiSdkChunks, isAiSdkChunk } from '../../src/adapters/ai-sdk';
import { parseJsonlStream } from '../../src/adapters/jsonl';
import { isKnownChunkType, type UiMessageChunk } from '../../src/core/chunks';

// One value per guard branch: accepted structural chunks, open families and
// every rejection reason, used to prove delegation and the message contract.
const accepted: UiMessageChunk[] = [
  { type: 'start', messageId: 'm1' },
  { type: 'start-step' },
  { type: 'finish', finishReason: 'stop' },
  { type: 'error', errorText: 'boom' },
  { type: 'text-start', id: 't_1' },
  { type: 'text-delta', id: 't_1', delta: 'hi' },
  { type: 'reasoning-end', id: 'r_1' },
  { type: 'tool-input-start', toolCallId: 'c_1', toolName: 'get_weather' },
  { type: 'tool-input-delta', toolCallId: 'c_1' },
  { type: 'tool-input-available', toolCallId: 'c_1' },
  { type: 'tool-approval-request', approvalId: 'a_1', toolCallId: 'c_1' },
  { type: 'tool-output-available', toolCallId: 'c_1' },
  { type: 'tool-output-denied', toolCallId: 'c_1' },
  { type: 'source-url' },
  { type: 'file' },
  { type: 'raw' },
  { type: 'data-anything', id: 'd_1' },
];

const rejected: unknown[] = [
  null,
  undefined,
  42,
  'start',
  true,
  [],
  {},
  { type: 7 },
  { type: null },
  { type: 'nope' },
  { type: 'text-start' },
  { type: 'tool-input-start' },
  { type: 'tool-approval-request', toolCallId: 'c_1' },
];

describe('isAiSdkChunk', () => {
  it('delegates the guard to isKnownChunkType, the protocol single source of truth', () => {
    for (const value of [...accepted, ...rejected]) {
      expect(isAiSdkChunk(value)).toBe(isKnownChunkType(value));
    }
  });

  it('accepts the structural chunk family', () => {
    for (const value of accepted) {
      expect(isAiSdkChunk(value)).toBe(true);
    }
  });

  it('rejects non-objects and discriminator violations', () => {
    for (const value of rejected) {
      expect(isAiSdkChunk(value)).toBe(false);
    }
  });
});

describe('coerceAiSdkChunks', () => {
  it('passes an empty list through as ok', () => {
    expect(coerceAiSdkChunks([])).toStrictEqual({ ok: true, value: [] });
  });

  it('returns all valid values in order when nothing fails the guard', () => {
    const values = [...accepted];
    expect(coerceAiSdkChunks(values)).toStrictEqual({ ok: true, value: values });
  });

  it('collects every failing value instead of failing fast and withholds the chunks', () => {
    const result = coerceAiSdkChunks([accepted[0], rejected[0], { type: 'nope' }, accepted[1]]);
    if (result.ok) {
      throw new Error('expected an error result');
    }
    expect(Object.keys(result).sort()).toEqual(['error', 'ok']);
    expect(result.error).toStrictEqual([
      {
        line: 1,
        message: 'not a UI message stream chunk: expected a JSON object, got null',
      },
      {
        line: 2,
        message: 'not a UI message stream chunk: unknown or malformed type "nope"',
      },
    ]);
  });

  it('fails nested arrays and undefined elements with collected errors', () => {
    const result = coerceAiSdkChunks([
      [{ type: 'start-step' }, { type: 'bogus' }],
      undefined,
      { type: 'text-start' },
    ]);
    if (result.ok) {
      throw new Error('expected an error result');
    }
    expect(result.error).toStrictEqual([
      {
        line: 0,
        message: 'not a UI message stream chunk: expected a JSON object, got array',
      },
      {
        line: 1,
        message: 'not a UI message stream chunk: expected a JSON object, got undefined',
      },
      {
        line: 2,
        message: 'not a UI message stream chunk: unknown or malformed type "text-start"',
      },
    ]);
  });

  it('reports the shared message forms for non-object kinds', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'not a UI message stream chunk: expected a JSON object, got null'],
      [undefined, 'not a UI message stream chunk: expected a JSON object, got undefined'],
      [[], 'not a UI message stream chunk: expected a JSON object, got array'],
      ['x', 'not a UI message stream chunk: expected a JSON object, got string'],
      [7, 'not a UI message stream chunk: expected a JSON object, got number'],
      [true, 'not a UI message stream chunk: expected a JSON object, got boolean'],
    ];
    for (const [value, message] of cases) {
      const result = coerceAiSdkChunks([value]);
      if (result.ok) {
        throw new Error(`expected an error result for ${JSON.stringify(value)}`);
      }
      expect(result.error[0]).toStrictEqual({ line: 0, message });
    }
  });

  it('reports the shared message forms for discriminator violations', () => {
    const cases: Array<[unknown, string]> = [
      [{}, 'not a UI message stream chunk: missing string "type" discriminator'],
      [{ type: true }, 'not a UI message stream chunk: missing string "type" discriminator'],
      [{ type: 'bogus' }, 'not a UI message stream chunk: unknown or malformed type "bogus"'],
      [
        { type: 'text-start' },
        'not a UI message stream chunk: unknown or malformed type "text-start"',
      ],
    ];
    for (const [value, message] of cases) {
      const result = coerceAiSdkChunks([value]);
      if (result.ok) {
        throw new Error(`expected an error result for ${JSON.stringify(value)}`);
      }
      expect(result.error[0]).toStrictEqual({ line: 0, message });
    }
  });

  it('reports 0-based source indexes where parseJsonlStream reports 1-based lines', () => {
    // The same offending value, the same message, two numbering conventions:
    // jsonl counts physical lines from 1, coerce counts array indexes from 0.
    const jsonl = parseJsonlStream('\nnull');
    const coerced = coerceAiSdkChunks([null]);
    if (jsonl.ok || coerced.ok) {
      throw new Error('expected error results from both adapters');
    }
    expect(jsonl.error[0]?.line).toBe(2);
    expect(coerced.error[0]?.line).toBe(0);
    expect(coerced.error[0]?.message).toBe(jsonl.error[0]?.message);
  });

  it('numbers a mixed list 0-based while jsonl numbers the same defects 1-based', () => {
    const coerced = coerceAiSdkChunks([{ type: 'start' }, null, []]);
    if (coerced.ok) {
      throw new Error('expected an error result');
    }
    expect(coerced.error.map((error) => error.line)).toStrictEqual([1, 2]);

    const jsonl = parseJsonlStream('{"type":"start"}\n\n[]');
    if (jsonl.ok) {
      throw new Error('expected an error result');
    }
    expect(jsonl.error[0]?.line).toBe(3);
  });
});
