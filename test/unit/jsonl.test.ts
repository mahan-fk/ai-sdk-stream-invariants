import { describe, expect, it } from 'bun:test';

import { parseJsonlStream } from '../../src/adapters/jsonl';
import type { UiMessageChunk } from '../../src/core/chunks';

function expectOk(text: string): UiMessageChunk[] {
  const result = parseJsonlStream(text);
  if (!result.ok) {
    throw new Error(
      `expected an ok result, got errors on lines ${result.error.map((e) => e.line)}`,
    );
  }
  return result.value;
}

function expectErrors(text: string) {
  const result = parseJsonlStream(text);
  if (result.ok) {
    throw new Error('expected an error result');
  }
  return result.error;
}

describe('parseJsonlStream', () => {
  describe('valid input', () => {
    it('parses one chunk per line, preserving order and payload fields', () => {
      const text = [
        '{"type":"start","messageId":"m1"}',
        '{"type":"start-step"}',
        '{"type":"data-custom","id":"d1"}',
        '{"type":"raw"}',
        '{"type":"finish","finishReason":"stop"}',
      ].join('\n');
      expect(parseJsonlStream(text)).toStrictEqual({
        ok: true,
        value: [
          { type: 'start', messageId: 'm1' },
          { type: 'start-step' },
          { type: 'data-custom', id: 'd1' },
          { type: 'raw' },
          { type: 'finish', finishReason: 'stop' },
        ],
      });
    });

    it('accepts data-* chunks as the open family of the protocol', () => {
      expect(expectOk('{"type":"data-anything","id":"x"}')).toStrictEqual([
        { type: 'data-anything', id: 'x' },
      ]);
    });

    it('returns an empty chunk list for empty or whitespace-only text', () => {
      expect(parseJsonlStream('')).toStrictEqual({ ok: true, value: [] });
      expect(parseJsonlStream('   \n\t\n  ')).toStrictEqual({ ok: true, value: [] });
    });

    it('skips blank lines, whitespace-only lines and CR remnants while parsing around them', () => {
      const chunks = expectOk('  {"type":"start"} \n\t\n\n{"type":"abort"}\r\n');
      expect(chunks).toStrictEqual([{ type: 'start' }, { type: 'abort' }]);
    });
  });

  describe('line numbering', () => {
    it('uses 1-based physical line numbers, counting skipped blank lines', () => {
      const errors = expectErrors('\n\nnull');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.line).toBe(3);
      expect(errors[0]?.message).toBe(
        'not a UI message stream chunk: expected a JSON object, got null',
      );
    });

    it('numbers errors after a leading blank line', () => {
      const errors = expectErrors('  \n{oops');
      expect(errors[0]?.line).toBe(2);
      expect(errors[0]?.message.startsWith('invalid JSON: ')).toBe(true);
    });
  });

  describe('error collection', () => {
    it('collects every malformed line instead of failing fast and withholds the valid chunks', () => {
      const text = [
        '{"type":"start"}',
        '{oops',
        'null',
        '[]',
        '"hi"',
        '42',
        'true',
        '{}',
        '{"type":true}',
        '{"type":"bogus"}',
        '{"type":"text-start"}',
        '{"type":"finish"}',
      ].join('\n');
      const result = parseJsonlStream(text);
      if (result.ok) {
        throw new Error('expected an error result');
      }
      // The ok:false variant carries no chunk data at all.
      expect(Object.keys(result).sort()).toEqual(['error', 'ok']);
      expect(result.error).toHaveLength(10);

      const [invalidJson] = result.error;
      expect(invalidJson?.line).toBe(2);
      // JSON.parse wording is engine-specific, so only the prefix is pinned.
      expect(invalidJson?.message.startsWith('invalid JSON: ')).toBe(true);
      expect((invalidJson?.message ?? '').length).toBeGreaterThan('invalid JSON: '.length);

      expect(result.error.slice(1)).toStrictEqual([
        {
          line: 3,
          message: 'not a UI message stream chunk: expected a JSON object, got null',
        },
        {
          line: 4,
          message: 'not a UI message stream chunk: expected a JSON object, got array',
        },
        {
          line: 5,
          message: 'not a UI message stream chunk: expected a JSON object, got string',
        },
        {
          line: 6,
          message: 'not a UI message stream chunk: expected a JSON object, got number',
        },
        {
          line: 7,
          message: 'not a UI message stream chunk: expected a JSON object, got boolean',
        },
        {
          line: 8,
          message: 'not a UI message stream chunk: missing string "type" discriminator',
        },
        {
          line: 9,
          message: 'not a UI message stream chunk: missing string "type" discriminator',
        },
        {
          line: 10,
          message: 'not a UI message stream chunk: unknown or malformed type "bogus"',
        },
        {
          line: 11,
          message: 'not a UI message stream chunk: unknown or malformed type "text-start"',
        },
      ]);
    });

    it('withholds every valid chunk when any line fails', () => {
      const result = parseJsonlStream('{"type":"start"}\nnull');
      if (result.ok) {
        throw new Error('expected an error result');
      }
      expect(Object.keys(result).sort()).toEqual(['error', 'ok']);
      expect(result.error).toStrictEqual([
        {
          line: 2,
          message: 'not a UI message stream chunk: expected a JSON object, got null',
        },
      ]);
    });
  });

  describe('guard-failure message forms', () => {
    const cases: Array<[string, string]> = [
      ['null', 'not a UI message stream chunk: expected a JSON object, got null'],
      ['[]', 'not a UI message stream chunk: expected a JSON object, got array'],
      ['"hi"', 'not a UI message stream chunk: expected a JSON object, got string'],
      ['42', 'not a UI message stream chunk: expected a JSON object, got number'],
      ['true', 'not a UI message stream chunk: expected a JSON object, got boolean'],
      ['{}', 'not a UI message stream chunk: missing string "type" discriminator'],
      ['{"type":null}', 'not a UI message stream chunk: missing string "type" discriminator'],
      ['{"type":"bogus"}', 'not a UI message stream chunk: unknown or malformed type "bogus"'],
      [
        '{"type":"text-start"}',
        'not a UI message stream chunk: unknown or malformed type "text-start"',
      ],
      [
        '{"type":"tool-approval-request","toolCallId":"c1"}',
        'not a UI message stream chunk: unknown or malformed type "tool-approval-request"',
      ],
      [
        '{"type":"tool-input-start"}',
        'not a UI message stream chunk: unknown or malformed type "tool-input-start"',
      ],
    ];

    for (const [line, message] of cases) {
      it(`reports ${line} as: ${message}`, () => {
        const errors = expectErrors(line);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toStrictEqual({ line: 1, message });
      });
    }
  });

  it('reports invalid JSON with the invalid JSON prefix', () => {
    const errors = expectErrors('{oops\n{"unterminated":');
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error.line).toBeGreaterThan(0);
      expect(error.message.startsWith('invalid JSON: ')).toBe(true);
      expect(error.message.length).toBeGreaterThan('invalid JSON: '.length);
    }
  });
});
