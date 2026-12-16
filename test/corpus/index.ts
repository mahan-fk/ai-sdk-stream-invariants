/**
 * Corpus loader for the five upstream @ai-sdk/langchain / vercel/ai bug
 * fixtures under test/corpus/<issue>/.
 *
 * Each issue directory holds a buggy.jsonl / fixed.jsonl pair (plus
 * source-events.jsonl where the failure is completeness-shaped) and a
 * manifest.json describing the expected validator outcome. The manifests are
 * the single source of truth: CORPUS is built by reading them synchronously
 * at module load.
 *
 * This module is test-support code and stays dependency-free (node:fs only);
 * it never imports src/. Tests pass the returned raw objects through their
 * own structural guard.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CorpusEntry {
  /** Full issue id, e.g. 'vercel/ai#18831'. */
  issue: string;
  /** Issue URL. */
  url: string;
  /** Directory name under test/corpus/, e.g. '18831'. */
  dir: string;
  /** Invariant / completeness codes expected for buggy.jsonl in its required mode. */
  buggyExpects: string[];
  /** Codes expected for fixed.jsonl; [] means the fixed stream must be clean. */
  fixedExpects: string[];
  /** True when the buggy fixture only fails against source-events.jsonl. */
  requiresSource: boolean;
  /**
   * True when buggy.jsonl is well-formed on its own, i.e. the validity oracle
   * cannot catch it and the completeness differ is required.
   */
  buggyAloneValid: boolean;
}

export type FixtureName = 'buggy.jsonl' | 'fixed.jsonl' | 'source-events.jsonl';

const CORPUS_ROOT = dirname(fileURLToPath(import.meta.url));

const ISSUE_DIRS = ['18831', '21146', '21548', '22806', '11415'] as const;

/** Subset of manifest.json fields this loader consumes (unknown for the rest). */
interface ManifestShape {
  issue: unknown;
  url: unknown;
  buggyExpects: unknown;
  fixedExpects: unknown;
  requiresSource: unknown;
  buggyAloneValid: unknown;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function loadEntry(dir: string): CorpusEntry {
  const manifestPath = join(CORPUS_ROOT, dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestShape;
  if (
    typeof manifest.issue !== 'string' ||
    typeof manifest.url !== 'string' ||
    !isStringArray(manifest.buggyExpects) ||
    !isStringArray(manifest.fixedExpects) ||
    typeof manifest.requiresSource !== 'boolean' ||
    typeof manifest.buggyAloneValid !== 'boolean'
  ) {
    throw new Error(`Corpus manifest is malformed: ${manifestPath}`);
  }
  return {
    issue: manifest.issue,
    url: manifest.url,
    dir,
    buggyExpects: manifest.buggyExpects,
    fixedExpects: manifest.fixedExpects,
    requiresSource: manifest.requiresSource,
    buggyAloneValid: manifest.buggyAloneValid,
  };
}

/** All five corpus entries, read from their manifests at import time. */
export const CORPUS: readonly CorpusEntry[] = ISSUE_DIRS.map(loadEntry);

/**
 * Parse a fixture JSONL file and return its raw objects in order.
 *
 * @param issue directory name under test/corpus/ ('18831') or the full issue
 *   id ('vercel/ai#18831'); both are accepted.
 * @param name fixture file name within the issue directory.
 * @throws if the issue directory or fixture file does not exist.
 */
export function loadFixture(issue: string, name: FixtureName): unknown[] {
  const dir = issue.includes('#') ? issue.slice(issue.indexOf('#') + 1) : issue;
  const filePath = join(CORPUS_ROOT, dir, name);
  if (!existsSync(filePath)) {
    throw new Error(`Fixture not found: ${filePath}`);
  }
  const chunks: unknown[] = [];
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      chunks.push(JSON.parse(trimmed) as unknown);
    }
  }
  return chunks;
}
