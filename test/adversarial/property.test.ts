// Adversarial property tests for the stream-invariant oracles.
//
// Generator model: a per-step blueprint (tools with delta payloads, text parts)
// is compiled into a stream by interleaving the chunks inside each step.
// Interleaving is driven by fc-generated tokens, so every replay is exact: each
// queue (one tool lifecycle, or one text start/delta/end triple) keeps its
// internal order while queues mix freely. Every property runs with the fixed
// recorded seed FC_SEED, so a CI failure reproduces the exact generated cases.

import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { reconstructLifecycles } from '../../src/core/completeness/differ';
import {
  checkCompleteness,
  checkStream,
  deriveExpectations,
  type MockStreamOptions,
  mockSourceEvents,
  mockStream,
  type UiMessageChunk,
} from '../../src/index';

/** Recorded fast-check seed: pin it here so CI replays identical cases. */
const FC_SEED = 20261217;

// Small bounds keep the suite in seconds (per the brief: max 4 steps,
// 3 tools/step, 3 deltas/tool, 2 text parts).
const MAX_STEPS = 4;
const MAX_TOOLS_PER_STEP = 3;
const MAX_DELTAS_PER_TOOL = 3;
const MAX_TEXT_PARTS_PER_STEP = 2;

interface ToolBlueprint {
  toolCallId: string;
  toolName: string;
  deltas: string[];
}

interface TextBlueprint {
  id: string;
  delta: string;
}

interface StepBlueprint {
  tools: ToolBlueprint[];
  texts: TextBlueprint[];
}

interface StreamBlueprint {
  steps: StepBlueprint[];
}

/** Blueprint plus the per-step interleaving tokens that compile it to chunks. */
interface GeneratedStream {
  blueprint: StreamBlueprint;
  interleave: number[][];
}

/** Indexing helper: array access that fails loudly instead of yielding undefined. */
function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`adversarial generator bug: index ${index} out of bounds`);
  }
  return value;
}

// Per-step blueprint data plus queue-choice tokens. Token i selects which queue
// the i-th emitted chunk of the step is taken from (falling through to the next
// non-empty queue when the selected one is exhausted), which preserves each
// queue's internal order while letting queues mix freely.
const stepArb = fc
  .record({
    tools: fc.array(
      fc.record({
        toolName: fc.constantFrom('get_weather', 'get_time', 'search_web'),
        deltas: fc.array(fc.string({ maxLength: 4 }), { maxLength: MAX_DELTAS_PER_TOOL }),
      }),
      { maxLength: MAX_TOOLS_PER_STEP },
    ),
    texts: fc.array(fc.string({ maxLength: 6 }), { maxLength: MAX_TEXT_PARTS_PER_STEP }),
  })
  .chain((raw) => {
    const queueCount = raw.tools.length + raw.texts.length;
    const chunkCount =
      raw.tools.reduce((total, tool) => total + tool.deltas.length + 3, 0) + raw.texts.length * 3;
    if (queueCount === 0) {
      return fc.constant({ raw, tokens: [] as number[] });
    }
    return fc
      .array(fc.integer({ min: 0, max: queueCount - 1 }), {
        minLength: chunkCount,
        maxLength: chunkCount,
      })
      .map((tokens) => ({ raw, tokens }));
  });

const streamArb = (minSteps: number): fc.Arbitrary<GeneratedStream> =>
  fc.array(stepArb, { minLength: minSteps, maxLength: MAX_STEPS }).map((steps) => ({
    blueprint: {
      steps: steps.map((step, stepIndex) => ({
        tools: step.raw.tools.map((tool, toolIndex) => ({
          toolCallId: `call_${stepIndex + 1}_${toolIndex + 1}`,
          toolName: tool.toolName,
          deltas: tool.deltas,
        })),
        texts: step.raw.texts.map((delta, partIndex) => ({
          id: `text_${stepIndex + 1}_${partIndex + 1}`,
          delta,
        })),
      })),
    },
    interleave: steps.map((step) => step.tokens),
  }));

/** One queue per tool lifecycle and per text part, each in protocol order. */
function queuesForStep(step: StepBlueprint): UiMessageChunk[][] {
  const queues: UiMessageChunk[][] = [];
  for (const tool of step.tools) {
    const lifecycle: UiMessageChunk[] = [
      { type: 'tool-input-start', toolCallId: tool.toolCallId, toolName: tool.toolName },
    ];
    for (const delta of tool.deltas) {
      lifecycle.push({
        type: 'tool-input-delta',
        toolCallId: tool.toolCallId,
        inputTextDelta: delta,
      });
    }
    lifecycle.push({
      type: 'tool-input-available',
      toolCallId: tool.toolCallId,
      toolName: tool.toolName,
      input: { call: tool.toolCallId },
    });
    lifecycle.push({
      type: 'tool-output-available',
      toolCallId: tool.toolCallId,
      output: { call: tool.toolCallId, ok: true },
    });
    queues.push(lifecycle);
  }
  for (const text of step.texts) {
    queues.push([
      { type: 'text-start', id: text.id },
      { type: 'text-delta', id: text.id, delta: text.delta },
      { type: 'text-end', id: text.id },
    ]);
  }
  return queues;
}

/** Interleave queues into one step body: per-queue order preserved, mixing free. */
function interleave(
  queues: readonly (readonly UiMessageChunk[])[],
  tokens: readonly number[],
): UiMessageChunk[] {
  if (queues.length === 0) {
    return [];
  }
  const heads = queues.map(() => 0);
  const chunks: UiMessageChunk[] = [];
  let remaining = queues.reduce((total, queue) => total + queue.length, 0);
  for (let position = 0; remaining > 0; position += 1) {
    const token = position < tokens.length ? at(tokens, position) : 0;
    const start = ((token % queues.length) + queues.length) % queues.length;
    let picked = -1;
    for (let offset = 0; offset < queues.length; offset += 1) {
      const candidate = (start + offset) % queues.length;
      if (at(heads, candidate) < at(queues, candidate).length) {
        picked = candidate;
        break;
      }
    }
    if (picked < 0) {
      break;
    }
    const queue = at(queues, picked);
    const head = at(heads, picked);
    chunks.push(at(queue, head));
    heads[picked] = head + 1;
    remaining -= 1;
  }
  return chunks;
}

/** Compile a generated stream: start, then per step start-step/body/finish-step, then finish. */
function buildStream(generated: GeneratedStream): UiMessageChunk[] {
  const chunks: UiMessageChunk[] = [{ type: 'start', messageId: 'adversarial-property' }];
  generated.blueprint.steps.forEach((step, stepIndex) => {
    chunks.push({ type: 'start-step' });
    chunks.push(...interleave(queuesForStep(step), at(generated.interleave, stepIndex)));
    chunks.push({ type: 'finish-step' });
  });
  chunks.push({ type: 'finish', finishReason: 'stop' });
  return chunks;
}

type MutationName =
  | 'drop-tool-input-start'
  | 'output-before-input'
  | 'duplicate-tool-input-start'
  | 'chunk-after-error'
  | 'drop-final-finish-step'
  | 'resurrect-earlier-lifecycle';

interface MutationOutcome {
  chunks: UiMessageChunk[];
  expectedCode: string;
  expectedCount: number;
  expectedToolCallId: string | null;
  expectedStep: number | null;
}

interface ToolRef {
  stepIndex: number;
  toolIndex: number;
  toolCallId: string;
}

// Any known chunk type that drives no state: appending one after an injected
// error chunk must produce INV-07 and nothing else.
const AFTER_ERROR_CHUNKS: readonly UiMessageChunk[] = [
  { type: 'message-metadata' },
  { type: 'source-url' },
  { type: 'file' },
  { type: 'raw' },
];

function allToolRefs(blueprint: StreamBlueprint): ToolRef[] {
  const refs: ToolRef[] = [];
  blueprint.steps.forEach((step, stepIndex) => {
    step.tools.forEach((tool, toolIndex) => {
      refs.push({ stepIndex, toolIndex, toolCallId: tool.toolCallId });
    });
  });
  return refs;
}

function resurrectCandidates(
  blueprint: StreamBlueprint,
): { source: ToolRef; laterStepIndex: number }[] {
  const candidates: { source: ToolRef; laterStepIndex: number }[] = [];
  blueprint.steps.forEach((step, stepIndex) => {
    step.tools.forEach((tool, toolIndex) => {
      for (let later = stepIndex + 1; later < blueprint.steps.length; later += 1) {
        candidates.push({
          source: { stepIndex, toolIndex, toolCallId: tool.toolCallId },
          laterStepIndex: later,
        });
      }
    });
  });
  return candidates;
}

function applicableMutations(generated: GeneratedStream): MutationName[] {
  const mutations: MutationName[] = [];
  if (allToolRefs(generated.blueprint).length > 0) {
    mutations.push('drop-tool-input-start', 'output-before-input', 'duplicate-tool-input-start');
  }
  mutations.push('chunk-after-error', 'drop-final-finish-step');
  if (resurrectCandidates(generated.blueprint).length > 0) {
    mutations.push('resurrect-earlier-lifecycle');
  }
  return mutations;
}

function indexOfType(
  chunks: readonly UiMessageChunk[],
  toolCallId: string,
  type: 'tool-input-start' | 'tool-output-available',
): number {
  const index = chunks.findIndex(
    (chunk) => 'toolCallId' in chunk && chunk.toolCallId === toolCallId && chunk.type === type,
  );
  if (index < 0) {
    throw new Error(`adversarial generator bug: no ${type} chunk for ${toolCallId}`);
  }
  return index;
}

/** Index of the finish-step chunk that closes the (0-based) step `stepIndex`. */
function finishStepIndexOf(chunks: readonly UiMessageChunk[], stepIndex: number): number {
  let seen = 0;
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.type === 'finish-step') {
      if (seen === stepIndex) {
        return index;
      }
      seen += 1;
    }
  }
  throw new Error('adversarial generator bug: missing finish-step');
}

function applyMutation(
  original: readonly UiMessageChunk[],
  generated: GeneratedStream,
  mutation: MutationName,
  pick: number,
): MutationOutcome {
  const blueprint = generated.blueprint;
  const toolRefs = allToolRefs(blueprint);
  switch (mutation) {
    case 'drop-tool-input-start': {
      const target = at(toolRefs, pick % toolRefs.length);
      const tool = at(at(blueprint.steps, target.stepIndex).tools, target.toolIndex);
      const start = indexOfType(original, tool.toolCallId, 'tool-input-start');
      return {
        chunks: original.filter((_, index) => index !== start),
        expectedCode: 'INV-02',
        // every remaining tool-input-delta plus the tool-input-available fire INV-02 eagerly
        expectedCount: tool.deltas.length + 1,
        expectedToolCallId: tool.toolCallId,
        expectedStep: target.stepIndex + 1,
      };
    }
    case 'output-before-input': {
      const target = at(toolRefs, pick % toolRefs.length);
      const start = indexOfType(original, target.toolCallId, 'tool-input-start');
      const output = indexOfType(original, target.toolCallId, 'tool-output-available');
      const outputChunk = at(original, output);
      const withoutOutput = [...original.slice(0, output), ...original.slice(output + 1)];
      return {
        chunks: [...withoutOutput.slice(0, start), outputChunk, ...withoutOutput.slice(start)],
        expectedCode: 'INV-01',
        expectedCount: 1,
        expectedToolCallId: target.toolCallId,
        expectedStep: target.stepIndex + 1,
      };
    }
    case 'duplicate-tool-input-start': {
      const target = at(toolRefs, pick % toolRefs.length);
      const start = indexOfType(original, target.toolCallId, 'tool-input-start');
      const startChunk = at(original, start);
      return {
        chunks: [...original.slice(0, start + 1), startChunk, ...original.slice(start + 1)],
        expectedCode: 'INV-04',
        expectedCount: 1,
        expectedToolCallId: target.toolCallId,
        expectedStep: target.stepIndex + 1,
      };
    }
    case 'chunk-after-error': {
      const trailer = at(AFTER_ERROR_CHUNKS, pick % AFTER_ERROR_CHUNKS.length);
      const finish = at(original, original.length - 1);
      return {
        chunks: [
          ...original.slice(0, original.length - 1),
          { type: 'error', errorText: 'injected by adversarial property' },
          trailer,
          finish,
        ],
        expectedCode: 'INV-07',
        // only the trailer and the trailing finish arrive after the injected error
        expectedCount: 2,
        expectedToolCallId: null,
        expectedStep: null,
      };
    }
    case 'drop-final-finish-step': {
      // The INV-06 truncation shape: removing the final finish-step leaves the
      // last step open when the finish chunk arrives. (Removing the trailing
      // finish chunk itself is NOT a violation in this oracle: a cleanly closed
      // stream without finish stays valid, matching the pinned unit-suite
      // semantics; INV-06 governs finish ordering, not finish absence.)
      let lastFinishStep = -1;
      original.forEach((chunk, index) => {
        if (chunk.type === 'finish-step') {
          lastFinishStep = index;
        }
      });
      if (lastFinishStep < 0) {
        throw new Error('adversarial generator bug: missing finish-step');
      }
      return {
        chunks: [...original.slice(0, lastFinishStep), ...original.slice(lastFinishStep + 1)],
        expectedCode: 'INV-06',
        // exactly one: finish arrived while the last step was still open
        expectedCount: 1,
        expectedToolCallId: null,
        expectedStep: blueprint.steps.length,
      };
    }
    case 'resurrect-earlier-lifecycle': {
      const candidates = resurrectCandidates(blueprint);
      const target = at(candidates, pick % candidates.length);
      const tool = at(at(blueprint.steps, target.source.stepIndex).tools, target.source.toolIndex);
      const lifecycle = original.filter(
        (chunk) => 'toolCallId' in chunk && chunk.toolCallId === tool.toolCallId,
      );
      const insertAt = finishStepIndexOf(original, target.laterStepIndex);
      return {
        chunks: [...original.slice(0, insertAt), ...lifecycle, ...original.slice(insertAt)],
        expectedCode: 'INV-05',
        // ancestor replay is confirmed at the re-emitted tool-input-available (input identity
        // matches the closed lifecycle); the surrounding re-emitted chunks stay clean
        expectedCount: 1,
        expectedToolCallId: tool.toolCallId,
        expectedStep: target.laterStepIndex + 1,
      };
    }
  }
}

describe('adversarial property suite', () => {
  it('P1 valid streams accepted: every legal interleaving of the blueprint model is valid', () => {
    fc.assert(
      fc.property(streamArb(1), (generated) => {
        const stream = buildStream(generated);
        const report = checkStream(stream);
        expect(report.valid).toBe(true);
        expect(report.violations).toEqual([]);
        expect(report.stats.chunks).toBe(stream.length);
        expect(report.stats.steps).toBe(generated.blueprint.steps.length);
        expect(report.stats.toolCalls).toBe(allToolRefs(generated.blueprint).length);
        expect(report.stats.textParts).toBe(
          generated.blueprint.steps.reduce((total, step) => total + step.texts.length, 0),
        );
      }),
      { seed: FC_SEED, numRuns: 100 },
    );
  });

  it('P2 single-violation injection: each mutation produces exactly its expected code', () => {
    fc.assert(
      fc.property(streamArb(2), fc.integer({ min: 0, max: 9999 }), (generated, pick) => {
        const original = buildStream(generated);
        expect(checkStream(original).valid).toBe(true);
        for (const mutation of applicableMutations(generated)) {
          const outcome = applyMutation(original, generated, mutation, pick);
          const report = checkStream(outcome.chunks);
          expect(report.valid).toBe(false);
          expect(report.violations).toHaveLength(outcome.expectedCount);
          for (const violation of report.violations) {
            expect(violation.code).toBe(outcome.expectedCode);
            expect(violation.toolCallId).toBe(outcome.expectedToolCallId);
            if (outcome.expectedStep !== null) {
              expect(violation.step).toBe(outcome.expectedStep);
            }
          }
        }
      }),
      { seed: FC_SEED, numRuns: 75 },
    );
  });

  it('P3 differential round-trip: mockStream matches mockSourceEvents through both oracles', () => {
    const mockOptionsArb: fc.Arbitrary<MockStreamOptions> = fc
      .record({
        steps: fc.integer({ min: 1, max: 4 }),
        toolsPerStep: fc.integer({ min: 0, max: 3 }),
        textPartsPerStep: fc.integer({ min: 0, max: 2 }),
        // <= 4 keeps splitEvenly fragment counts exact
        deltasPerTool: fc.integer({ min: 0, max: 4 }),
        seed: fc.integer({ min: 0, max: 0x7fffffff }),
      })
      .map((options) => ({ ...options, includeStart: true }));
    fc.assert(
      fc.property(mockOptionsArb, (options) => {
        const stream = mockStream(options);
        const derived = deriveExpectations(mockSourceEvents(options));
        expect(derived.ok).toBe(true);
        if (!derived.ok) {
          return;
        }
        const observed = reconstructLifecycles(stream);
        expect(observed).toHaveLength(derived.value.length);
        expect(
          observed.map((lifecycle) => ({
            step: lifecycle.step,
            toolCallId: lifecycle.toolCallId,
            toolName: lifecycle.toolName,
            inputAvailable: lifecycle.inputAvailable,
            outputAvailable: lifecycle.outputAvailable,
          })),
        ).toEqual(
          derived.value.map((expectation) => ({
            step: expectation.step,
            toolCallId: expectation.toolCallId,
            toolName: expectation.toolName,
            inputAvailable: true,
            outputAvailable: expectation.hasOutput,
          })),
        );
        const completeness = checkCompleteness(stream, derived.value);
        expect(completeness.valid).toBe(true);
        expect(completeness.violations).toEqual([]);
        expect(completeness.stats.steps).toBe(options.steps);
        expect(completeness.stats.toolCalls).toBe(options.steps * options.toolsPerStep);
      }),
      { seed: FC_SEED, numRuns: 80 },
    );
  });
});
