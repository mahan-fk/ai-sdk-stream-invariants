import { describe, expect, it } from 'bun:test';

import type { UiMessageChunk } from '../../src/core/chunks';
import { checkCompleteness, reconstructLifecycles } from '../../src/core/completeness/differ';
import type { ToolLifecycleExpectation } from '../../src/core/completeness/expectations';

const startChunk: UiMessageChunk = { type: 'start', messageId: 'msg_1' };
const startStepChunk: UiMessageChunk = { type: 'start-step' };
const finishStepChunk: UiMessageChunk = { type: 'finish-step' };
const finishChunk: UiMessageChunk = { type: 'finish', finishReason: 'stop' };
const errorChunk: UiMessageChunk = { type: 'error', errorText: 'boom' };

// exactOptionalPropertyTypes forbids passing `toolName: undefined`, so each
// builder branches instead of relying on the optional field.
function toolInputStart(toolCallId: string, toolName?: string): UiMessageChunk {
  return toolName === undefined
    ? { type: 'tool-input-start', toolCallId }
    : { type: 'tool-input-start', toolCallId, toolName };
}

function toolInputDelta(toolCallId: string): UiMessageChunk {
  return { type: 'tool-input-delta', toolCallId, inputTextDelta: '{"par' };
}

function toolInputAvailable(toolCallId: string, toolName?: string): UiMessageChunk {
  return toolName === undefined
    ? { type: 'tool-input-available', toolCallId }
    : { type: 'tool-input-available', toolCallId, toolName };
}

function toolInputError(toolCallId: string, toolName?: string): UiMessageChunk {
  return toolName === undefined
    ? { type: 'tool-input-error', toolCallId, errorText: 'bad input' }
    : { type: 'tool-input-error', toolCallId, toolName, errorText: 'bad input' };
}

function toolOutputAvailable(toolCallId: string): UiMessageChunk {
  return { type: 'tool-output-available', toolCallId, output: { ok: true } };
}

function toolOutputError(toolCallId: string): UiMessageChunk {
  return { type: 'tool-output-error', toolCallId, errorText: 'tool failed' };
}

function toolOutputDenied(toolCallId: string): UiMessageChunk {
  return { type: 'tool-output-denied', toolCallId };
}

function toolApprovalRequest(toolCallId: string): UiMessageChunk {
  return { type: 'tool-approval-request', approvalId: 'approval_1', toolCallId };
}

function expectation(
  step: number,
  toolCallId: string,
  hasOutput = false,
  toolName = 'get_weather',
): ToolLifecycleExpectation {
  return { step, toolCallId, toolName, hasOutput };
}

function firstViolation(report: {
  violations: ReturnType<typeof checkCompleteness>['violations'];
}) {
  const [violation] = report.violations;
  if (violation === undefined) {
    throw new Error('expected at least one violation');
  }
  return violation;
}

// Stream whose only defect is a missing tool output: input arrived, nothing
// explains why no output followed. The common base of the COMP-02 matrix.
const missingOutputStream: UiMessageChunk[] = [
  startStepChunk,
  toolInputStart('call_1'),
  toolInputDelta('call_1'),
  toolInputAvailable('call_1'),
  finishStepChunk,
];

describe('reconstructLifecycles', () => {
  it('returns no observations for an empty stream', () => {
    expect(reconstructLifecycles([])).toStrictEqual([]);
  });

  it('assigns chunks before any start-step to the step 0 region', () => {
    expect(reconstructLifecycles([toolInputStart('call_1', 'get_weather')])).toStrictEqual([
      {
        step: 0,
        toolCallId: 'call_1',
        toolName: 'get_weather',
        inputAvailable: false,
        outputAvailable: false,
      },
    ]);
  });

  it('increments the step only on start-step; chunks after finish-step stay in the same step', () => {
    const chunks = [
      startStepChunk,
      toolInputStart('call_1'),
      finishStepChunk,
      toolInputStart('call_2'),
      startStepChunk,
      toolInputStart('call_3'),
    ];
    expect(
      reconstructLifecycles(chunks).map((lifecycle) => [lifecycle.step, lifecycle.toolCallId]),
    ).toStrictEqual([
      [1, 'call_1'],
      [1, 'call_2'],
      [2, 'call_3'],
    ]);
  });

  it('sets inputAvailable and outputAvailable only after the respective chunks', () => {
    const chunks = [
      startStepChunk,
      toolInputStart('call_1', 'get_weather'),
      toolInputDelta('call_1'),
      toolInputAvailable('call_1'),
      toolOutputAvailable('call_1'),
    ];
    expect(reconstructLifecycles(chunks)).toStrictEqual([
      {
        step: 1,
        toolCallId: 'call_1',
        toolName: 'get_weather',
        inputAvailable: true,
        outputAvailable: true,
      },
    ]);
  });

  it('reports output without input when only tool-output-available arrives', () => {
    const chunks = [
      startStepChunk,
      toolInputStart('call_1', 'get_weather'),
      toolOutputAvailable('call_1'),
    ];
    expect(reconstructLifecycles(chunks)).toStrictEqual([
      {
        step: 1,
        toolCallId: 'call_1',
        toolName: 'get_weather',
        inputAvailable: false,
        outputAvailable: true,
      },
    ]);
  });

  it('keeps the first tool name revealed for the lifecycle and ignores later ones', () => {
    const chunks = [toolInputStart('call_1', 'first'), toolInputAvailable('call_1', 'second')];
    expect(reconstructLifecycles(chunks)[0]?.toolName).toBe('first');
  });

  it('adopts the tool name from tool-input-available when the start carried none', () => {
    const chunks = [toolInputStart('call_1'), toolInputAvailable('call_1', 'via_available')];
    expect(reconstructLifecycles(chunks)[0]?.toolName).toBe('via_available');
  });

  it('adopts the tool name from tool-input-error when no earlier chunk carried one', () => {
    const chunks = [toolInputStart('call_1'), toolInputError('call_1', 'via_error')];
    expect(reconstructLifecycles(chunks)[0]?.toolName).toBe('via_error');
  });

  it('leaves toolName null when only deltas, outputs or approval chunks arrive', () => {
    const chunks = [
      startStepChunk,
      toolInputDelta('call_1'),
      toolOutputAvailable('call_1'),
      toolApprovalRequest('call_2'),
    ];
    expect(reconstructLifecycles(chunks).map((lifecycle) => lifecycle.toolName)).toStrictEqual([
      null,
      null,
    ]);
  });

  it('counts an approval request as presence for the lifecycle', () => {
    const chunks = [startStepChunk, toolApprovalRequest('call_1')];
    expect(reconstructLifecycles(chunks)).toStrictEqual([
      {
        step: 1,
        toolCallId: 'call_1',
        toolName: null,
        inputAvailable: false,
        outputAvailable: false,
      },
    ]);
  });

  it('returns lifecycles in first-appearance order', () => {
    const chunks = [startStepChunk, toolInputStart('call_2'), toolInputStart('call_1')];
    expect(reconstructLifecycles(chunks).map((lifecycle) => lifecycle.toolCallId)).toStrictEqual([
      'call_2',
      'call_1',
    ]);
  });

  it('creates no lifecycle from non-tool chunks', () => {
    const chunks: UiMessageChunk[] = [
      startChunk,
      { type: 'text-start', id: 't_1' },
      { type: 'reasoning-start', id: 'r_1' },
      { type: 'raw' },
      { type: 'data-custom' },
      finishChunk,
    ];
    expect(reconstructLifecycles(chunks)).toStrictEqual([]);
  });
});

describe('checkCompleteness', () => {
  describe('COMP-01 missing-tool-lifecycle anchors', () => {
    it('anchors at the finish-step of the expectation step when present', () => {
      const chunks = [
        startChunk,
        startStepChunk,
        finishStepChunk,
        startStepChunk,
        finishStepChunk,
        finishChunk,
      ];
      const report = checkCompleteness(chunks, [
        expectation(1, 'call_1'),
        expectation(2, 'call_2'),
      ]);
      expect(report.violations).toHaveLength(2);
      const [first, second] = report.violations;
      expect(first?.chunkIndex).toBe(2);
      expect(first?.step).toBe(1);
      expect(first?.toolCallId).toBe('call_1');
      expect(second?.chunkIndex).toBe(4);
      expect(second?.step).toBe(2);
      expect(second?.toolCallId).toBe('call_2');
    });

    it('falls back to the last chunk when the expectation step has no finish-step', () => {
      const chunks = [startStepChunk, finishStepChunk, startStepChunk, finishChunk];
      const report = checkCompleteness(chunks, [expectation(2, 'call_2')]);
      expect(firstViolation(report).chunkIndex).toBe(chunks.length - 1);
    });

    it('falls back to the last chunk when the stream has no finish-step at all', () => {
      const chunks: UiMessageChunk[] = [
        startStepChunk,
        { type: 'text-start', id: 't_1' },
        finishChunk,
      ];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1')]);
      expect(firstViolation(report).chunkIndex).toBe(chunks.length - 1);
    });

    it('anchors at -1 for an empty stream', () => {
      const report = checkCompleteness([], [expectation(1, 'call_1')]);
      expect(firstViolation(report).chunkIndex).toBe(-1);
      expect(report.stats).toStrictEqual({
        chunks: 0,
        steps: 0,
        toolCalls: 0,
        textParts: 0,
        unknownChunks: 0,
      });
    });

    it('falls back to the last chunk for a step 0 expectation', () => {
      const chunks = [startStepChunk, finishStepChunk];
      const report = checkCompleteness(chunks, [expectation(0, 'call_0')]);
      expect(firstViolation(report).chunkIndex).toBe(chunks.length - 1);
    });

    it('is not suppressed by a stream-level error chunk and reports the exact violation', () => {
      const chunks = [startStepChunk, errorChunk, finishStepChunk];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1')]);
      expect(firstViolation(report)).toStrictEqual({
        code: 'COMP-01',
        message:
          'missing tool lifecycle: source events report tool "get_weather" ' +
          '(toolCallId "call_1") in step 1, but the stream never references that toolCallId ' +
          'in that step (silently dropped tool call, cf. vercel/ai#21146 and vercel/ai#22806)',
        issue: 'vercel/ai#21146',
        chunkIndex: 2,
        step: 1,
        toolCallId: 'call_1',
      });
    });
  });

  describe('COMP-02 missing-tool-output condition matrix', () => {
    interface Comp02Case {
      name: string;
      chunks: readonly UiMessageChunk[];
      expected: ToolLifecycleExpectation;
      fires: boolean;
    }

    const matrix: Comp02Case[] = [
      {
        name: 'every condition holds: input available, no output, nothing explains it',
        chunks: missingOutputStream,
        expected: expectation(1, 'call_1', true),
        fires: true,
      },
      {
        name: 'the source never emitted on_tool_end (hasOutput false)',
        chunks: missingOutputStream,
        expected: expectation(1, 'call_1', false),
        fires: false,
      },
      {
        name: 'the stream never reached tool-input-available',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputDelta('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'a tool-output-available did follow',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputAvailable('call_1'),
          toolOutputAvailable('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'a tool-output-error explains the missing output',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputAvailable('call_1'),
          toolOutputError('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'a tool-output-denied explains the missing output',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputAvailable('call_1'),
          toolOutputDenied('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'a tool-input-error after tool-input-available explains it',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputAvailable('call_1'),
          toolInputError('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'the tool call aborted at input before tool-input-available',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputError('call_1'),
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
      {
        name: 'a stream-level error chunk anywhere in the stream explains it',
        chunks: [
          startStepChunk,
          toolInputStart('call_1'),
          toolInputAvailable('call_1'),
          errorChunk,
          finishStepChunk,
        ],
        expected: expectation(1, 'call_1', true),
        fires: false,
      },
    ];

    for (const { name, chunks, expected, fires } of matrix) {
      it(`${fires ? 'fires' : 'is suppressed'} when ${name}`, () => {
        const report = checkCompleteness(chunks, [expected]);
        expect(report.valid).toBe(!fires);
        expect(report.violations.some((v) => v.code === 'COMP-02')).toBe(fires);
      });
    }

    it('reports the exact violation, anchored at the last tool chunk of the lifecycle', () => {
      const report = checkCompleteness(missingOutputStream, [expectation(1, 'call_1', true)]);
      expect(report.violations).toHaveLength(1);
      expect(firstViolation(report)).toStrictEqual({
        code: 'COMP-02',
        message:
          'missing tool output: toolCallId "call_1" reached tool-input-available in step 1 ' +
          'but no tool-output-available followed, and no tool-input-error, tool-output-error, ' +
          'tool-output-denied or stream-level error chunk explains the absence',
        issue: null,
        chunkIndex: 3,
        step: 1,
        toolCallId: 'call_1',
      });
    });

    it('anchors at the last tool chunk, even when it is not the tool-input-available chunk', () => {
      const chunks = [startStepChunk, toolInputAvailable('call_1'), toolInputDelta('call_1')];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1', true)]);
      expect(firstViolation(report).chunkIndex).toBe(2);
    });
  });

  describe('COMP-03 unexpected-tool-lifecycle', () => {
    it('reports the exact violation for a lifecycle with no source event', () => {
      const chunks = [startStepChunk, toolInputStart('ghost'), finishStepChunk];
      const report = checkCompleteness(chunks, []);
      expect(report.violations).toHaveLength(1);
      expect(firstViolation(report)).toStrictEqual({
        code: 'COMP-03',
        message:
          'unexpected tool lifecycle: the stream delivered tool chunks for toolCallId ' +
          '"ghost" in step 1, but the source events contain no on_tool_start for that ' +
          'toolCallId in that step',
        issue: null,
        chunkIndex: 1,
        step: 1,
        toolCallId: 'ghost',
      });
    });

    it('anchors at the first chunk that references the lifecycle', () => {
      const chunks = [startStepChunk, toolOutputAvailable('ghost'), toolInputStart('ghost')];
      const report = checkCompleteness(chunks, []);
      expect(firstViolation(report).chunkIndex).toBe(1);
    });

    it('flags only the unexpected lifecycle when an expected one coexists', () => {
      const chunks = [
        startStepChunk,
        toolInputStart('call_1'),
        toolInputStart('ghost'),
        finishStepChunk,
      ];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1')]);
      expect(report.violations).toHaveLength(1);
      expect(firstViolation(report).code).toBe('COMP-03');
      expect(firstViolation(report).toolCallId).toBe('ghost');
    });

    it('matches on (step, toolCallId) alone, so a toolName mismatch is not a violation', () => {
      const chunks = [
        startStepChunk,
        toolInputStart('call_1', 'get_weather'),
        toolInputAvailable('call_1'),
        finishStepChunk,
      ];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1', false, 'other_name')]);
      expect(report.valid).toBe(true);
      expect(report.violations).toStrictEqual([]);
    });

    it('pairs a step mismatch into COMP-01 and COMP-03 together', () => {
      const chunks = [startStepChunk, toolInputStart('call_1'), finishStepChunk];
      const report = checkCompleteness(chunks, [expectation(2, 'call_1')]);
      expect(report.violations.map((v) => v.code)).toStrictEqual(['COMP-01', 'COMP-03']);
    });
  });

  describe('expectation collapse', () => {
    it('collapses duplicate expectations for one (step, toolCallId); the last one wins', () => {
      const collapsed = checkCompleteness(missingOutputStream, [
        expectation(1, 'call_1', true),
        expectation(1, 'call_1', false),
      ]);
      expect(collapsed.valid).toBe(true);

      const lastDemandsOutput = checkCompleteness(missingOutputStream, [
        expectation(1, 'call_1', false),
        expectation(1, 'call_1', true),
      ]);
      expect(lastDemandsOutput.valid).toBe(false);
      expect(firstViolation(lastDemandsOutput).code).toBe('COMP-02');
    });
  });

  describe('stats and valid reports', () => {
    it('counts steps from start-step chunks, independent of finish-step chunks', () => {
      const report = checkCompleteness([startStepChunk, startStepChunk, finishChunk], []);
      expect(report.stats.steps).toBe(2);
    });

    it('keys text parts by (step, id), so the same id in two steps counts twice', () => {
      const chunks: UiMessageChunk[] = [
        { type: 'text-start', id: 't_1' },
        startStepChunk,
        { type: 'text-start', id: 't_1' },
        { type: 'text-delta', id: 't_1', delta: 'a' },
        { type: 'text-delta', id: 't_1', delta: 'b' },
      ];
      const report = checkCompleteness(chunks, []);
      expect(report.stats.textParts).toBe(2);
    });

    it('does not count reasoning parts as text parts', () => {
      const chunks: UiMessageChunk[] = [
        startStepChunk,
        { type: 'reasoning-start', id: 'r_1' },
        { type: 'reasoning-delta', id: 'r_1', delta: 'hmm' },
        { type: 'text-start', id: 't_1' },
      ];
      const report = checkCompleteness(chunks, []);
      expect(report.stats.textParts).toBe(1);
    });

    it('counts distinct observed (step, toolCallId) lifecycles only once', () => {
      const chunks = [
        startStepChunk,
        toolInputStart('call_1'),
        toolInputStart('call_1'),
        toolInputDelta('call_1'),
      ];
      const report = checkCompleteness(chunks, []);
      expect(report.stats.toolCalls).toBe(1);
      expect(report.stats.chunks).toBe(4);
    });

    it('always reports zero unknown chunks', () => {
      const report = checkCompleteness([startStepChunk, { type: 'raw' }], []);
      expect(report.stats.unknownChunks).toBe(0);
    });

    it('returns a valid report with exact stats for a complete stream', () => {
      const chunks: UiMessageChunk[] = [
        startChunk,
        startStepChunk,
        { type: 'text-start', id: 't_1' },
        { type: 'text-delta', id: 't_1', delta: 'hello' },
        { type: 'text-end', id: 't_1' },
        toolInputStart('call_1'),
        toolInputAvailable('call_1'),
        toolOutputAvailable('call_1'),
        finishStepChunk,
        finishChunk,
      ];
      const report = checkCompleteness(chunks, [expectation(1, 'call_1', true)]);
      expect(report.valid).toBe(true);
      expect(report.violations).toStrictEqual([]);
      expect(report.stats).toStrictEqual({
        chunks: 10,
        steps: 1,
        toolCalls: 1,
        textParts: 1,
        unknownChunks: 0,
      });
    });
  });
});
