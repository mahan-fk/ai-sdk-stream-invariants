import { describe, expect, test } from 'bun:test';
import { isKnownChunkType } from '../../src/core/chunks';

// Fields the guard keys state on (id, toolCallId, approvalId) are required; payload fields are not.
const PART_ID_TYPES = [
  'text-start',
  'text-delta',
  'text-end',
  'reasoning-start',
  'reasoning-delta',
  'reasoning-end',
];

const TOOL_CHUNK_TYPES = [
  'tool-input-start',
  'tool-input-delta',
  'tool-input-available',
  'tool-input-error',
  'tool-approval-request',
  'tool-output-available',
  'tool-output-error',
  'tool-output-denied',
];

describe('isKnownChunkType', () => {
  describe('accepts every v6 discriminator', () => {
    test('message-level control chunks', () => {
      expect(isKnownChunkType({ type: 'start' })).toBe(true);
      expect(isKnownChunkType({ type: 'start', messageId: 'msg-1' })).toBe(true);
      expect(isKnownChunkType({ type: 'start-step' })).toBe(true);
      expect(isKnownChunkType({ type: 'finish-step' })).toBe(true);
      expect(isKnownChunkType({ type: 'finish', finishReason: 'stop' })).toBe(true);
      expect(isKnownChunkType({ type: 'error', errorText: 'boom' })).toBe(true);
      expect(isKnownChunkType({ type: 'abort', reason: 'aborted by user' })).toBe(true);
      expect(isKnownChunkType({ type: 'message-metadata' })).toBe(true);
    });

    test('text part chunks keyed by a string id', () => {
      expect(isKnownChunkType({ type: 'text-start', id: 't0' })).toBe(true);
      expect(isKnownChunkType({ type: 'text-delta', id: 't0', delta: 'hi' })).toBe(true);
      expect(isKnownChunkType({ type: 'text-end', id: 't0' })).toBe(true);
    });

    test('reasoning part chunks keyed by a string id', () => {
      expect(isKnownChunkType({ type: 'reasoning-start', id: 'r0' })).toBe(true);
      expect(isKnownChunkType({ type: 'reasoning-delta', id: 'r0', delta: 'hm' })).toBe(true);
      expect(isKnownChunkType({ type: 'reasoning-end', id: 'r0' })).toBe(true);
    });

    test('tool lifecycle chunks keyed by a string toolCallId', () => {
      expect(isKnownChunkType({ type: 'tool-input-start', toolCallId: 'c', toolName: 't' })).toBe(
        true,
      );
      expect(
        isKnownChunkType({ type: 'tool-input-delta', toolCallId: 'c', inputTextDelta: '{}' }),
      ).toBe(true);
      expect(isKnownChunkType({ type: 'tool-input-available', toolCallId: 'c', input: {} })).toBe(
        true,
      );
      expect(
        isKnownChunkType({ type: 'tool-input-error', toolCallId: 'c', errorText: 'bad json' }),
      ).toBe(true);
      expect(
        isKnownChunkType({ type: 'tool-output-available', toolCallId: 'c', output: '42' }),
      ).toBe(true);
      expect(isKnownChunkType({ type: 'tool-output-error', toolCallId: 'c' })).toBe(true);
      expect(isKnownChunkType({ type: 'tool-output-denied', toolCallId: 'c' })).toBe(true);
    });

    test('tool-approval-request with both approvalId and toolCallId', () => {
      expect(
        isKnownChunkType({ type: 'tool-approval-request', approvalId: 'appr-1', toolCallId: 'c' }),
      ).toBe(true);
    });

    test('data-* is an open family: any discriminator with the data- prefix', () => {
      expect(isKnownChunkType({ type: 'data-weather' })).toBe(true);
      expect(isKnownChunkType({ type: 'data-some-extended-name', data: { temp: 21 } })).toBe(true);
      expect(isKnownChunkType({ type: 'data-products', id: 'p1', transient: true })).toBe(true);
    });

    test('raw is accepted as a benign pass-through although it is not in the v6 wire union', () => {
      // recorded streams may carry provider-level raw chunks; rejecting them here would make the
      // default evaluator mode fail on legal recordings (see INV-11)
      expect(isKnownChunkType({ type: 'raw', value: 'provider-bytes' })).toBe(true);
      expect(isKnownChunkType({ type: 'raw', rawValue: 'provider-bytes' })).toBe(true);
      expect(isKnownChunkType({ type: 'raw' })).toBe(true);
    });

    test('source and file chunks', () => {
      expect(
        isKnownChunkType({ type: 'source-url', sourceId: 's1', url: 'https://example.com' }),
      ).toBe(true);
      expect(
        isKnownChunkType({ type: 'source-document', sourceId: 's2', mediaType: 'text/plain' }),
      ).toBe(true);
      expect(isKnownChunkType({ type: 'file', url: 'https://example.com/f.png' })).toBe(true);
    });
  });

  describe('rejects non-chunks', () => {
    test('null, undefined, primitives and arrays', () => {
      expect(isKnownChunkType(null)).toBe(false);
      expect(isKnownChunkType(undefined)).toBe(false);
      expect(isKnownChunkType(42)).toBe(false);
      expect(isKnownChunkType('start')).toBe(false);
      expect(isKnownChunkType(true)).toBe(false);
      expect(isKnownChunkType([])).toBe(false);
      expect(isKnownChunkType([{ type: 'start' }])).toBe(false);
    });

    test('missing or non-string type discriminator', () => {
      expect(isKnownChunkType({})).toBe(false);
      expect(isKnownChunkType({ messageId: 'msg-1' })).toBe(false);
      expect(isKnownChunkType({ type: 42 })).toBe(false);
      expect(isKnownChunkType({ type: null })).toBe(false);
      expect(isKnownChunkType({ type: ['start'] })).toBe(false);
    });
  });

  describe('rejects known discriminators with a missing or non-string key field', () => {
    test.each(PART_ID_TYPES)('%s requires a string id', (type) => {
      expect(isKnownChunkType({ type })).toBe(false);
      expect(isKnownChunkType({ type, id: 7 })).toBe(false);
      expect(isKnownChunkType({ type, id: null })).toBe(false);
    });

    test.each(TOOL_CHUNK_TYPES)('%s requires a string toolCallId', (type) => {
      expect(isKnownChunkType({ type })).toBe(false);
      expect(isKnownChunkType({ type, toolCallId: 7 })).toBe(false);
      expect(isKnownChunkType({ type, toolCallId: null })).toBe(false);
    });

    test('tool-approval-request additionally requires a string approvalId', () => {
      expect(isKnownChunkType({ type: 'tool-approval-request', toolCallId: 'c' })).toBe(false);
      expect(isKnownChunkType({ type: 'tool-approval-request', approvalId: 'appr-1' })).toBe(false);
      expect(
        isKnownChunkType({ type: 'tool-approval-request', toolCallId: 7, approvalId: 'appr-1' }),
      ).toBe(false);
      expect(
        isKnownChunkType({ type: 'tool-approval-request', toolCallId: 'c', approvalId: 7 }),
      ).toBe(false);
    });
  });

  test('returns false for unknown discriminators; accepting unknowns is the evaluator policy', () => {
    // the guard only vouches for known shapes; default-mode acceptance of unknown chunks
    // (INV-11 territory) happens in checkStream, not here
    expect(isKnownChunkType({ type: 'teleport' })).toBe(false);
    // 'data' lacks the hyphen, so it is not a member of the open data-<name> family
    expect(isKnownChunkType({ type: 'data' })).toBe(false);
    // discriminators are case-sensitive
    expect(isKnownChunkType({ type: 'Text-Start', id: 't0' })).toBe(false);
  });
});
