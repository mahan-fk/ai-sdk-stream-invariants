import { describe, expect, test } from 'bun:test';
import { getInvariant, INVARIANTS } from '../../src/core/invariants/definitions';

const EXPECTED_CODES = [
  'INV-01',
  'INV-02',
  'INV-03',
  'INV-04',
  'INV-05',
  'INV-06',
  'INV-07',
  'INV-08',
  'INV-09',
  'INV-10',
  'INV-11',
];

// Only these three have a reproducer issue; every other invariant links null.
const ISSUE_BY_CODE: Record<string, string> = {
  'INV-01': 'https://github.com/vercel/ai/issues/21548',
  'INV-02': 'https://github.com/vercel/ai/issues/18831',
  'INV-05': 'https://github.com/vercel/ai/issues/11415',
};

describe('INVARIANTS', () => {
  test('has exactly 11 entries INV-01..INV-11 in order', () => {
    expect(INVARIANTS).toHaveLength(11);
    expect(INVARIANTS.map((invariant) => invariant.code)).toEqual(EXPECTED_CODES);
  });

  test('codes are unique', () => {
    const codes = INVARIANTS.map((invariant) => invariant.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  test('every entry carries a non-empty id and description', () => {
    for (const invariant of INVARIANTS) {
      expect(invariant.id.length).toBeGreaterThan(0);
      expect(invariant.description.length).toBeGreaterThan(0);
    }
  });

  test('issue links exist only on INV-01, INV-02 and INV-05', () => {
    for (const invariant of INVARIANTS) {
      expect(invariant.issue).toBe(ISSUE_BY_CODE[invariant.code] ?? null);
    }
  });
});

describe('getInvariant', () => {
  test('round-trips every code to its own definition', () => {
    for (const invariant of INVARIANTS) {
      expect(getInvariant(invariant.code)).toBe(invariant);
    }
  });

  test('returns undefined for unknown, empty or wrongly-cased codes', () => {
    expect(getInvariant('INV-00')).toBeUndefined();
    expect(getInvariant('INV-12')).toBeUndefined();
    expect(getInvariant('')).toBeUndefined();
    expect(getInvariant('inv-01')).toBeUndefined();
  });
});
