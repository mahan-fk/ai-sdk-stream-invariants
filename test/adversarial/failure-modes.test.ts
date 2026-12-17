// Adversarial failure-mode tests: one test per documented degenerate input,
// terminator rule, parser mode and hostile-payload hazard. Each test names the
// mode it pins. Step numbers in violations are 1-based (the state machine counts
// start-step chunks from 1, mirroring the differ).

import { describe, expect, it } from 'bun:test';
import {
  checkStream,
  coerceAiSdkChunks,
  type MockStreamOptions,
  mockStream,
  parseJsonlStream,
  type UiMessageChunk,
} from '../../src/index';

describe('adversarial failure modes', () => {
  describe('degenerate streams', () => {
    it('empty chunk array is valid with zero stats', () => {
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

    it('only [start] is valid: no step was opened, so nothing needs terminating', () => {
      // A cleanly closed stream without a trailing finish chunk is not a
      // validity violation in this oracle (INV-06 governs finish ordering, not
      // absence — the pinned unit-suite semantics); a bare start is the
      // degenerate case of that and stays valid.
      const report = checkStream([{ type: 'start', messageId: 'only-start' }]);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats).toEqual({
        chunks: 1,
        steps: 0,
        toolCalls: 0,
        textParts: 0,
        unknownChunks: 0,
      });
    });

    it('only [finish] fires INV-10 (no leading start) then INV-06 (before any finish-step)', () => {
      const report = checkStream([{ type: 'finish', finishReason: 'stop' }]);
      expect(report.valid).toBe(false);
      expect(report.violations.map((violation) => violation.code)).toEqual(['INV-10', 'INV-06']);
      expect(report.violations[0]?.chunkIndex).toBe(0);
      expect(report.violations[1]?.chunkIndex).toBe(0);
    });

    it('10,000-chunk valid mock stream completes checkStream in under 5 seconds', () => {
      const options: MockStreamOptions = {
        steps: 250,
        toolsPerStep: 4,
        textPartsPerStep: 4,
        deltasPerTool: 4,
        seed: 20261216,
        includeStart: true,
      };
      const stream = mockStream(options);
      expect(stream.length).toBeGreaterThanOrEqual(10_000);
      const startedAt = Date.now();
      const report = checkStream(stream);
      const elapsedMs = Date.now() - startedAt;
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.stats.steps).toBe(options.steps);
      expect(elapsedMs).toBeLessThan(5_000);
    });
  });

  describe('guard path and unknown chunks', () => {
    it('{type: "tool-input-start"} missing toolCallId takes the guard path and never throws', () => {
      const malformed = { type: 'tool-input-start' } as unknown as UiMessageChunk;
      expect(() => checkStream([malformed])).not.toThrow();
      expect(() => checkStream([malformed], { strictUnknown: true })).not.toThrow();
      // non-strict: counted as an unknown chunk, no violation is emitted
      const nonStrict = checkStream([malformed]);
      expect(nonStrict.valid).toBe(true);
      expect(nonStrict.stats.unknownChunks).toBe(1);
      expect(nonStrict.stats.chunks).toBe(1);
      expect(nonStrict.violations).toEqual([]);
      // strict: the same guard failure becomes INV-11
      const strict = checkStream([malformed], { strictUnknown: true });
      expect(strict.valid).toBe(false);
      expect(strict.violations).toHaveLength(1);
      expect(strict.violations[0]?.code).toBe('INV-11');
      expect(strict.violations[0]?.chunkIndex).toBe(0);
      expect(strict.stats.unknownChunks).toBe(1);
    });

    it('{type: "custom-future-part"} unknown chunk: counted in unknownChunks non-strict, INV-11 in strict', () => {
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'unknown-mode' },
        { type: 'start-step' },
        { type: 'custom-future-part' } as unknown as UiMessageChunk,
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
      ];
      // non-strict: an unknown chunk must not invalidate an otherwise valid stream
      const nonStrict = checkStream(stream);
      expect(nonStrict.valid).toBe(true);
      expect(nonStrict.violations).toEqual([]);
      expect(nonStrict.stats.unknownChunks).toBe(1);
      expect(nonStrict.stats.chunks).toBe(5);
      // strict: INV-11 anchored at the unknown chunk's index
      const strict = checkStream(stream, { strictUnknown: true });
      expect(strict.valid).toBe(false);
      expect(strict.violations).toHaveLength(1);
      expect(strict.violations[0]?.code).toBe('INV-11');
      expect(strict.violations[0]?.chunkIndex).toBe(2);
      expect(strict.stats.unknownChunks).toBe(1);
    });
  });

  describe('terminators', () => {
    it('chunks after finish fire INV-06', () => {
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'after-finish' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
        { type: 'message-metadata' },
      ];
      const report = checkStream(stream);
      expect(report.valid).toBe(false);
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]?.code).toBe('INV-06');
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.step).toBe(1);
    });

    it('duplicate finish fires INV-06', () => {
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'duplicate-finish' },
        { type: 'start-step' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
        { type: 'finish', finishReason: 'stop' },
      ];
      const report = checkStream(stream);
      expect(report.valid).toBe(false);
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]?.code).toBe('INV-06');
      expect(report.violations[0]?.chunkIndex).toBe(4);
      expect(report.violations[0]?.message).toContain('more than once');
    });

    it('error mid-stream then more chunks fires INV-07 for every trailing chunk', () => {
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'error-mid-stream' },
        { type: 'start-step' },
        { type: 'text-start', id: 't1' },
        { type: 'error', errorText: 'boom' },
        { type: 'text-delta', id: 't1', delta: 'after' },
        { type: 'text-end', id: 't1' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
      ];
      const report = checkStream(stream);
      expect(report.valid).toBe(false);
      expect(report.violations).toHaveLength(4);
      expect(report.violations.map((violation) => violation.code)).toEqual([
        'INV-07',
        'INV-07',
        'INV-07',
        'INV-07',
      ]);
      expect(report.violations.map((violation) => violation.chunkIndex)).toEqual([4, 5, 6, 7]);
    });

    it('same toolCallId in two consecutive steps without prior output does NOT fire INV-05', () => {
      // vercel/ai#18831 shape: id reuse across steps is legal while the first
      // lifecycle never delivered output (INV-05 needs an earlier-step closure)
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'reuse-without-output' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'reused', toolName: 'get_time' },
        { type: 'tool-input-available', toolCallId: 'reused', toolName: 'get_time', input: {} },
        { type: 'finish-step' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'reused', toolName: 'get_time' },
        { type: 'tool-input-available', toolCallId: 'reused', toolName: 'get_time', input: {} },
        { type: 'tool-output-available', toolCallId: 'reused', output: { ok: true } },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
      ];
      const report = checkStream(stream);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
      expect(report.violations.some((violation) => violation.code === 'INV-05')).toBe(false);
      expect(report.stats.toolCalls).toBe(2);

      // positive control: giving step 1 an output makes the same reuse an INV-05
      const withPriorOutput: UiMessageChunk[] = [
        ...stream.slice(0, 4),
        { type: 'tool-output-available', toolCallId: 'reused', output: { ok: true } },
        ...stream.slice(4),
      ];
      const control = checkStream(withPriorOutput);
      expect(control.valid).toBe(false);
      expect(
        control.violations.some(
          (violation) => violation.code === 'INV-05' && violation.toolCallId === 'reused',
        ),
      ).toBe(true);
    });
  });

  describe('unicode toolCallIds', () => {
    it('unicode toolCallIds flow through violations verbatim', () => {
      const unicodeIds = ['تماس-۱', '调用-一', '调用-تماس-1'];
      for (const toolCallId of unicodeIds) {
        const stream: UiMessageChunk[] = [
          { type: 'start', messageId: 'unicode' },
          { type: 'start-step' },
          { type: 'tool-input-delta', toolCallId, inputTextDelta: 'x' },
          { type: 'finish-step' },
          { type: 'finish', finishReason: 'stop' },
        ];
        const report = checkStream(stream);
        expect(report.valid).toBe(false);
        expect(report.violations).toHaveLength(1);
        expect(report.violations[0]?.code).toBe('INV-02');
        expect(report.violations[0]?.toolCallId).toBe(toolCallId);
        expect(report.violations[0]?.step).toBe(1);
        expect(report.violations[0]?.message).toContain(toolCallId);
      }
    });
  });

  describe('hostile payloads', () => {
    it('circular object payload does not hang checkStream', () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const stream: UiMessageChunk[] = [
        { type: 'start', messageId: 'circular' },
        { type: 'start-step' },
        { type: 'tool-input-start', toolCallId: 'circular', toolName: 'get_time' },
        {
          type: 'tool-input-available',
          toolCallId: 'circular',
          toolName: 'get_time',
          input: circular,
        },
        { type: 'tool-output-available', toolCallId: 'circular', output: circular },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop' },
      ];
      const report = checkStream(stream);
      expect(report.valid).toBe(true);
      expect(report.violations).toEqual([]);
    }, 15_000);
  });

  describe('parseJsonlStream', () => {
    it('empty string parses ok to an empty chunk list', () => {
      const result = parseJsonlStream('');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual([]);
      }
    });

    it('newline-only input parses ok to an empty chunk list', () => {
      const result = parseJsonlStream('\n\n\n\n');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual([]);
      }
    });

    it('BOM-prefixed first line is tolerated: trim() strips U+FEFF before JSON.parse', () => {
      // Spec note: the failure-mode brief expected a BOM-prefixed first line to
      // fail JSON.parse and report 'invalid JSON' at line 1. That is not what
      // this implementation (or ECMAScript) does: JSON.parse rejects U+FEFF,
      // but parseJsonlStream trims each line first, and String.prototype.trim
      // classifies U+FEFF (zero-width no-break space) as whitespace, so the
      // BOM is stripped and line 1 parses cleanly. Documented as-is; no src fix
      // (per the brief). A BOM genuinely reaching JSON.parse would fail, but
      // the trim in the adapter prevents exactly that.
      const text = `\uFEFF${'{"type":"start"}'}\n{"type":"finish"}`;
      const result = parseJsonlStream(text);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.map((chunk) => chunk.type)).toEqual(['start', 'finish']);
      }
    });

    it('a ~10MB single line parses memory-safely and completes', () => {
      const payloadLength = 10 * 1024 * 1024;
      const line = `{"type":"text-delta","id":"big","delta":"${'x'.repeat(payloadLength)}"}`;
      const result = parseJsonlStream(line);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toHaveLength(1);
        const chunk = result.value[0];
        expect(chunk?.type).toBe('text-delta');
        if (chunk?.type === 'text-delta') {
          expect(chunk.delta?.length).toBe(payloadLength);
        }
      }
    }, 20_000);

    it('CRLF line endings parse each physical line', () => {
      const text = '{"type":"start"}\r\n{"type":"start-step"}\r\n';
      const result = parseJsonlStream(text);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.map((chunk) => chunk.type)).toEqual(['start', 'start-step']);
      }
    });

    it('trailing-comma JSON reports a parse error with the correct line number', () => {
      const text = '{"type":"start"}\n{"type":"finish","finishReason":"stop",}';
      const result = parseJsonlStream(text);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toHaveLength(1);
        const first = result.error[0];
        expect(first?.line).toBe(2);
        expect(first?.message).toContain('invalid JSON');
      }
    });
  });

  describe('coerceAiSdkChunks', () => {
    it('nested arrays and undefined elements produce collected guard errors at 0-based indices', () => {
      const values: unknown[] = [['nested', 'array'], undefined, { type: 'start' }, null];
      const result = coerceAiSdkChunks(values);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.map((error) => error.line)).toEqual([0, 1, 3]);
        expect(result.error[0]?.message).toContain('got array');
        expect(result.error[1]?.message).toContain('got undefined');
        expect(result.error[2]?.message).toContain('got null');
      }
      // failing inputs are reported exhaustively and the chunk list is withheld
      // on any error; a clean list comes back whole.
      const clean = coerceAiSdkChunks([{ type: 'start' }, { type: 'finish' }]);
      expect(clean.ok).toBe(true);
      if (clean.ok) {
        expect(clean.value).toHaveLength(2);
      }
    });
  });
});
