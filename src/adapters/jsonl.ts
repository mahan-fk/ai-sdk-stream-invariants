// JSONL input adapter: one UI message stream chunk per line. Malformed input is
// collected exhaustively (never fail-fast) so a caller sees every problem at
// once. Objects failing the structural chunk guard are reported as parse
// errors, not unknown chunks; the CLI distinguishes malformed JSON from
// protocol-unknown types by the message text ('invalid JSON:' vs
// 'not a UI message stream chunk:').

import { isKnownChunkType, type UiMessageChunk } from '../core/chunks';
import type { Result } from '../core/types';

export interface JsonlParseError {
  line: number;
  message: string;
}

/**
 * Parse JSONL text into UI message stream chunks.
 *
 * Blank lines (including whitespace-only and CR/LF remnants) are skipped.
 * Every malformed line is collected: a line that fails JSON parsing, or that
 * parses but fails the structural chunk guard from core/chunks, becomes a
 * JsonlParseError. Line numbers are 1-based physical line numbers of the
 * input text (blank lines still count). The result is ok only when every
 * non-blank line is a known chunk; otherwise the valid chunks are withheld
 * and all errors are returned.
 */
export function parseJsonlStream(text: string): Result<UiMessageChunk[], JsonlParseError[]> {
  const chunks: UiMessageChunk[] = [];
  const errors: JsonlParseError[] = [];
  for (const [offset, rawLine] of text.split('\n').entries()) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      errors.push({ line: offset + 1, message: `invalid JSON: ${describeThrown(error)}` });
      continue;
    }
    if (isKnownChunkType(parsed)) {
      chunks.push(parsed);
    } else {
      errors.push({ line: offset + 1, message: describeNonChunk(parsed) });
    }
  }
  return errors.length > 0 ? { ok: false, error: errors } : { ok: true, value: chunks };
}

function describeThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Mirrored in src/adapters/ai-sdk.ts: the guard-failure wording is the CLI's
// contract for telling protocol-unknown types apart from malformed JSON.
function describeNonChunk(value: unknown): string {
  // Arrays pass `typeof === 'object'` but are not JSON objects; without the
  // Array.isArray check they would fall into the discriminator branch and the
  // describeJsonKind 'array' case below would be unreachable.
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
