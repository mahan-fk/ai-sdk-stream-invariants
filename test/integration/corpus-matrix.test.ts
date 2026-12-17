// Every corpus pair must reproduce its manifest outcome through the public oracles:
// validity via checkStream, plus completeness via deriveExpectations + checkCompleteness
// exactly when the manifest demands source events. The manifests are the source of
// truth, so the fired code set is compared for equality in both directions.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coerceAiSdkChunks } from '../../src/adapters/ai-sdk';
import type { UiMessageChunk } from '../../src/core/chunks';
import { checkCompleteness } from '../../src/core/completeness/differ';
import { deriveExpectations, type SourceToolEvent } from '../../src/core/completeness/expectations';
import { checkStream } from '../../src/core/invariants/evaluator';
import type { CheckReport } from '../../src/core/types';
import { CORPUS, type CorpusEntry, loadFixture } from '../corpus/index';

const CORPUS_ROOT = join(import.meta.dir, '..', 'corpus');

interface FixtureOutcome {
  validity: CheckReport;
  completeness: CheckReport | null;
  codes: string[];
}

function guardFixture(entry: CorpusEntry, name: 'buggy.jsonl' | 'fixed.jsonl'): UiMessageChunk[] {
  const result = coerceAiSdkChunks(loadFixture(entry.dir, name));
  if (!result.ok) {
    throw new Error(`${entry.issue} ${name} failed the chunk guard: ${result.error[0]?.message}`);
  }
  return result.value;
}

// Run a fixture in its required mode: always the validity oracle, and additionally the
// completeness differ when the manifest's requiresSource flag is set.
function runFixture(entry: CorpusEntry, name: 'buggy.jsonl' | 'fixed.jsonl'): FixtureOutcome {
  const chunks = guardFixture(entry, name);
  const validity = checkStream(chunks);
  const codes = new Set(validity.violations.map((violation) => violation.code));
  let completeness: CheckReport | null = null;
  if (entry.requiresSource) {
    const events = loadFixture(entry.dir, 'source-events.jsonl') as SourceToolEvent[];
    const expectations = deriveExpectations(events);
    if (!expectations.ok) {
      throw new Error(`${entry.issue} source events failed to derive: ${expectations.error}`);
    }
    completeness = checkCompleteness(chunks, expectations.value);
    for (const violation of completeness.violations) {
      codes.add(violation.code);
    }
  }
  return { validity, completeness, codes: [...codes] };
}

describe('corpus matrix', () => {
  for (const entry of CORPUS) {
    describe(entry.issue, () => {
      it('buggy.jsonl fires exactly the manifest codes in its required mode', () => {
        const outcome = runFixture(entry, 'buggy.jsonl');
        const expected = [...new Set(entry.buggyExpects)];
        expect(outcome.codes.length, `${entry.issue}: expected at least one code`).toBeGreaterThan(
          0,
        );
        for (const code of expected) {
          expect(
            outcome.codes.includes(code),
            `${entry.issue}: expected ${code} to fire, got [${outcome.codes.join(', ')}]`,
          ).toBe(true);
        }
        for (const code of outcome.codes) {
          expect(
            expected.includes(code),
            `${entry.issue}: unexpected ${code}, expected [${expected.join(', ')}]`,
          ).toBe(true);
        }
      });

      it('fixed.jsonl is clean in its required mode', () => {
        const outcome = runFixture(entry, 'fixed.jsonl');
        expect(outcome.validity.valid, `${entry.issue}: fixed.jsonl must be valid`).toBe(true);
        expect(outcome.validity.violations).toEqual([]);
        if (outcome.completeness !== null) {
          expect(outcome.completeness.valid, `${entry.issue}: fixed.jsonl must be complete`).toBe(
            true,
          );
          expect(outcome.completeness.violations).toEqual([]);
        }
      });

      if (entry.buggyAloneValid) {
        it('buggy.jsonl passes the validity oracle on its own', () => {
          // vercel/ai#21146 and vercel/ai#22806 are well-formed but incomplete: the
          // values-only / direct-model stream silently drops the completed tool call,
          // so the validity oracle alone cannot flag it and the completeness differ
          // against source-events.jsonl is required.
          const validity = checkStream(guardFixture(entry, 'buggy.jsonl'));
          expect(validity.valid).toBe(true);
          expect(validity.violations).toEqual([]);
        });
      }

      it('manifest documents its provenance, fix status and issue url', () => {
        const manifest = JSON.parse(
          readFileSync(join(CORPUS_ROOT, entry.dir, 'manifest.json'), 'utf8'),
        ) as { fixedIn?: unknown; upstreamFix?: unknown; provenance?: unknown };
        const fixDocumented =
          (typeof manifest.fixedIn === 'string' && manifest.fixedIn.length > 0) ||
          manifest.upstreamFix === 'none-closed-without-fix';
        expect(
          fixDocumented,
          `${entry.issue}: fixedIn must be a non-empty string or upstreamFix must be 'none-closed-without-fix'`,
        ).toBe(true);
        expect(
          typeof manifest.provenance === 'string' && manifest.provenance.length > 0,
          `${entry.issue}: provenance must be a non-empty string`,
        ).toBe(true);
        expect(
          entry.url.startsWith('https://github.com/vercel/ai/issues/'),
          `${entry.issue}: url must point at the vercel/ai issue tracker`,
        ).toBe(true);
      });
    });
  }
});
