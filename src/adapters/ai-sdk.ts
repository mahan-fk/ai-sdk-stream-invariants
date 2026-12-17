// Structural by design: this adapter never imports the `ai` package at
// runtime, so the validator does not require any specific SDK version.

import { isKnownChunkType, type UiMessageChunk } from '../core/chunks';
import type { Result } from '../core/types';
import type { JsonlParseError } from './jsonl';

/**
 * Structural guard for AI SDK UI message stream chunks; delegates to
 * isKnownChunkType in core/chunks (the single source of truth for the
 * protocol's discriminator set).
 */
export function isAiSdkChunk(value: unknown): value is UiMessageChunk {
  return isKnownChunkType(value);
}

/**
 * Coerce a list of unknown values (e.g. parsed JSON) into chunks, collecting
 * every failing value instead of failing fast. The 0-based source index is
 * reported as the JsonlParseError `line`, mirroring the error-message
 * contract of parseJsonlStream in src/adapters/jsonl.ts.
 */
export function coerceAiSdkChunks(
  values: readonly unknown[],
): Result<UiMessageChunk[], JsonlParseError[]> {
  const chunks: UiMessageChunk[] = [];
  const errors: JsonlParseError[] = [];
  for (const [index, value] of values.entries()) {
    if (isKnownChunkType(value)) {
      chunks.push(value);
    } else {
      errors.push({ line: index, message: describeNonChunk(value) });
    }
  }
  return errors.length > 0 ? { ok: false, error: errors } : { ok: true, value: chunks };
}

// Mirrored from src/adapters/jsonl.ts so each adapter stays independently
// importable without widening either file's public surface.
function describeNonChunk(value: unknown): string {
  // Arrays pass `typeof === 'object'` but are not JSON objects; see the
  // mirrored reasoning in src/adapters/jsonl.ts.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `not a UI message stream chunk: expected a JSON object, got ${describeJsonKind(value)}`;
  }
  const type = (value as Record<string, unknown>).type;
  if (typeof type !== 'string') {
    return 'not a UI message stream chunk: missing string "type" discriminator';
  }
  return `not a UI message stream chunk: unknown or malformed type ${JSON.stringify(type)}`;
}

function describeJsonKind(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}
