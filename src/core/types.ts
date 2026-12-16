export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export interface Violation {
  code: string;
  message: string;
  issue: string | null;
  chunkIndex: number;
  step: number | null;
  toolCallId: string | null;
}

export interface StreamStats {
  chunks: number;
  steps: number;
  toolCalls: number;
  textParts: number;
  unknownChunks: number;
}

export interface CheckReport {
  valid: boolean;
  violations: Violation[];
  stats: StreamStats;
}
