// Deterministic synthetic stream factory used by tests, property tests and the
// benchmark. The same seed and options always produce the same stream, and
// mockSourceEvents(opts) emits exactly the source events mockStream(opts)
// encodes, so deriveExpectations(mockSourceEvents(opts)) diffs against
// mockStream(opts) with zero violations. Tool names and ids are pure
// functions of (seed, step, index), never of PRNG draw order, which is what
// keeps the two factories in sync; the PRNG only shapes payload text.

import type { UiMessageChunk } from '../core/chunks';
import type { SourceToolEvent } from '../core/completeness/expectations';

export interface MockStreamOptions {
  /** Steps to emit; 0 emits start/finish only, which the validity oracle flags as INV-06. */
  steps: number;
  /** Tool lifecycles per step. */
  toolsPerStep: number;
  /** Text parts per step; each gets start, one delta and end. */
  textPartsPerStep: number;
  /** tool-input-delta chunks per tool lifecycle; 0 emits none (input still arrives via tool-input-available). */
  deltasPerTool: number;
  /** PRNG seed; required. There is no Math.random anywhere in this module. */
  seed: number;
  /** Emit the leading start chunk; false yields the INV-10 shape (no leading start). */
  includeStart: boolean;
}

const TOOL_NAMES = ['get_weather', 'get_time', 'search_web', 'read_file', 'send_email'] as const;

const TEXT_WORDS = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
] as const;

// mulberry32: small public-domain 32-bit seeded PRNG.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pure function of (seed, step, index): the same name in mockStream and
// mockSourceEvents regardless of PRNG consumption order.
function toolNameFor(seed: number, step: number, index: number): string {
  const hash = Math.abs(
    Math.imul(seed, 0x9e3779b1) ^ Math.imul(step, 0x85ebca6b) ^ Math.imul(index, 0xc2b2ae35),
  );
  return TOOL_NAMES[hash % TOOL_NAMES.length] ?? 'get_weather';
}

function toolCallIdFor(step: number, index: number): string {
  return `call_${step}_${index}`;
}

function drawText(rand: () => number): string {
  const wordCount = 2 + Math.floor(rand() * 5);
  const words: string[] = [];
  for (let i = 0; i < wordCount; i += 1) {
    const word = TEXT_WORDS[Math.floor(rand() * TEXT_WORDS.length)];
    words.push(word ?? 'alpha');
  }
  return words.join(' ');
}

// Split text into at most `parts` fragments whose concatenation is `text`
// (fewer fragments when the text is shorter than `parts`).
function splitEvenly(text: string, parts: number): string[] {
  if (parts <= 0 || text.length === 0) {
    return [];
  }
  const size = Math.ceil(text.length / parts);
  const fragments: string[] = [];
  for (let start = 0; start < text.length; start += size) {
    fragments.push(text.slice(start, start + size));
  }
  return fragments;
}

/**
 * Emit a fully valid UI message stream: optional start, then per step a
 * start-step, the text parts (start, one delta, end), the tool lifecycles
 * (tool-input-start, `deltasPerTool` tool-input-delta chunks whose payloads
 * concatenate to the input JSON, tool-input-available,
 * tool-output-available) and a finish-step, then the final finish chunk.
 */
export function mockStream(opts: MockStreamOptions): UiMessageChunk[] {
  const rand = mulberry32(opts.seed);
  const chunks: UiMessageChunk[] = [];
  if (opts.includeStart) {
    chunks.push({ type: 'start', messageId: `mock-${opts.seed}` });
  }
  for (let step = 1; step <= opts.steps; step += 1) {
    chunks.push({ type: 'start-step' });
    for (let part = 1; part <= opts.textPartsPerStep; part += 1) {
      const id = `text_${step}_${part}`;
      chunks.push({ type: 'text-start', id });
      chunks.push({ type: 'text-delta', id, delta: drawText(rand) });
      chunks.push({ type: 'text-end', id });
    }
    for (let tool = 1; tool <= opts.toolsPerStep; tool += 1) {
      const toolCallId = toolCallIdFor(step, tool);
      const toolName = toolNameFor(opts.seed, step, tool);
      const input = { step, tool, seed: opts.seed };
      chunks.push({ type: 'tool-input-start', toolCallId, toolName });
      for (const fragment of splitEvenly(JSON.stringify(input), opts.deltasPerTool)) {
        chunks.push({ type: 'tool-input-delta', toolCallId, inputTextDelta: fragment });
      }
      chunks.push({ type: 'tool-input-available', toolCallId, toolName, input });
      chunks.push({
        type: 'tool-output-available',
        toolCallId,
        output: { step, tool, seed: opts.seed, ok: true },
      });
    }
    chunks.push({ type: 'finish-step' });
  }
  chunks.push({ type: 'finish', finishReason: 'stop' });
  return chunks;
}

/**
 * Emit the source tool events for the same seed and options as mockStream:
 * an on_tool_start / on_tool_end pair per tool lifecycle, in step order, so
 * deriveExpectations over these events matches the stream exactly. Options
 * that only shape the stream (deltasPerTool, textPartsPerStep, includeStart)
 * are accepted for signature parity and ignored.
 */
export function mockSourceEvents(opts: MockStreamOptions): SourceToolEvent[] {
  const events: SourceToolEvent[] = [];
  for (let step = 1; step <= opts.steps; step += 1) {
    for (let tool = 1; tool <= opts.toolsPerStep; tool += 1) {
      const event: SourceToolEvent = {
        type: 'on_tool_start',
        step,
        toolCallId: toolCallIdFor(step, tool),
        toolName: toolNameFor(opts.seed, step, tool),
      };
      events.push(event);
      events.push({ ...event, type: 'on_tool_end' });
    }
  }
  return events;
}
