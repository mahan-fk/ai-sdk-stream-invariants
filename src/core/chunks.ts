// Discriminators mirror UIMessageChunk in ai@6.0.348 (node_modules/ai/dist/index.d.ts, line 2034):
// v6 names the step delimiters start-step/finish-step and gives tool-input-delta the payload field
// inputTextDelta. Two deliberate divergences from the installed wire union, both documented here:
// 1. `raw` is not part of the v6 UIMessageChunk union (it exists in the model-level TextStreamPart);
//    this model accepts it as a benign pass-through because recorded streams may carry provider-level
//    raw chunks and unknown types must not be rejected by default (see INV-11).
// 2. tool-input-delta also tolerates the library spec's `delta` alias; no invariant reads the payload.
// Field policy: fields the validator keys state on (toolCallId, id, approvalId) are required; payload
// fields are optional because this oracle validates chunk sequences, not payload schemas.

export type UiMessageChunk =
  | { type: 'start'; messageId?: string }
  | { type: 'start-step' }
  | { type: 'finish-step' }
  | { type: 'finish'; finishReason?: string }
  | { type: 'error'; errorText?: string }
  | { type: 'abort'; reason?: string }
  | { type: 'message-metadata' }
  | { type: 'text-start'; id: string }
  | { type: 'text-delta'; id: string; delta?: string }
  | { type: 'text-end'; id: string }
  | { type: 'reasoning-start'; id: string }
  | { type: 'reasoning-delta'; id: string; delta?: string }
  | { type: 'reasoning-end'; id: string }
  | {
      type: 'tool-input-start';
      toolCallId: string;
      toolName?: string;
      inputEncoding?: 'json' | 'text';
    }
  | { type: 'tool-input-delta'; toolCallId: string; inputTextDelta?: string; delta?: string }
  | { type: 'tool-input-available'; toolCallId: string; toolName?: string; input?: unknown }
  | {
      type: 'tool-input-error';
      toolCallId: string;
      toolName?: string;
      input?: unknown;
      errorText?: string;
    }
  | { type: 'tool-approval-request'; approvalId: string; toolCallId: string }
  | { type: 'tool-output-available'; toolCallId: string; output?: unknown }
  | { type: 'tool-output-error'; toolCallId: string; errorText?: string }
  | { type: 'tool-output-denied'; toolCallId: string }
  | { type: 'source-url'; sourceId?: string; url?: string; title?: string }
  | {
      type: 'source-document';
      sourceId?: string;
      mediaType?: string;
      title?: string;
      filename?: string;
    }
  | { type: 'file'; url?: string; mediaType?: string }
  | { type: `data-${string}`; id?: string; data?: unknown; transient?: boolean }
  | { type: 'raw'; value?: unknown; rawValue?: unknown };

export type ChunkTypeName = UiMessageChunk['type'];

const TOOL_CHUNK_TYPES: ReadonlySet<string> = new Set([
  'tool-input-start',
  'tool-input-delta',
  'tool-input-available',
  'tool-input-error',
  'tool-approval-request',
  'tool-output-available',
  'tool-output-error',
  'tool-output-denied',
]);

const PART_ID_CHUNK_TYPES: ReadonlySet<string> = new Set([
  'text-start',
  'text-delta',
  'text-end',
  'reasoning-start',
  'reasoning-delta',
  'reasoning-end',
]);

const KNOWN_CHUNK_TYPES: ReadonlySet<string> = new Set([
  'start',
  'start-step',
  'finish-step',
  'finish',
  'error',
  'abort',
  'message-metadata',
  'source-url',
  'source-document',
  'file',
  'raw',
  ...TOOL_CHUNK_TYPES,
  ...PART_ID_CHUNK_TYPES,
]);

export function isKnownChunkType(value: unknown): value is UiMessageChunk {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const chunk = value as Record<string, unknown>;
  if (typeof chunk.type !== 'string') {
    return false;
  }
  // data-<name> chunks are an open family: any `data-` discriminator is protocol-legal
  if (chunk.type.startsWith('data-')) {
    return true;
  }
  if (!KNOWN_CHUNK_TYPES.has(chunk.type)) {
    return false;
  }
  if (PART_ID_CHUNK_TYPES.has(chunk.type)) {
    return typeof chunk.id === 'string';
  }
  if (TOOL_CHUNK_TYPES.has(chunk.type)) {
    if (typeof chunk.toolCallId !== 'string') {
      return false;
    }
    return chunk.type !== 'tool-approval-request' || typeof chunk.approvalId === 'string';
  }
  return true;
}
