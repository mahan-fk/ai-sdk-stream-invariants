// Public API of ai-sdk-stream-invariants.
//
// Two oracles: the validity oracle answers "is the stream well-formed?" and the
// completeness oracle answers "does the stream carry every tool lifecycle the
// agent's source events require?" A stream can pass validity and fail
// completeness (silently dropped tool calls), which is why both are exposed.

// AI SDK input adapter: structural guard plus coercion of parsed values into chunks.
export { coerceAiSdkChunks, isAiSdkChunk } from './adapters/ai-sdk';
// Input adapters: JSONL parsing plus deterministic stream and source-event fixtures.
export { type JsonlParseError, parseJsonlStream } from './adapters/jsonl';
export { type MockStreamOptions, mockSourceEvents, mockStream } from './adapters/mock';
// Protocol model.
export { isKnownChunkType, type UiMessageChunk } from './core/chunks';
// Completeness oracle: expected tool lifecycles vs. the lifecycles the stream delivered.
export { checkCompleteness } from './core/completeness/differ';
export {
  deriveExpectations,
  type SourceToolEvent,
  type ToolLifecycleExpectation,
} from './core/completeness/expectations';
export {
  getInvariant,
  INVARIANTS,
  type InvariantDefinition,
} from './core/invariants/definitions';
// Validity oracle: ordering and lifecycle invariants over the chunk sequence.
export { type CheckOptions, checkStream } from './core/invariants/evaluator';
// Shared result types.
export type { CheckReport, Result, StreamStats, Violation } from './core/types';
// Test-framework matcher (usable from Vitest without a Vitest dependency).
export { type MatcherResult, toMatchStreamInvariants } from './matcher/vitest';
