import { describe, expect, it } from 'bun:test';
import { streamInvariantsVitestExtend, toMatchStreamInvariants } from '../../src/matcher/vitest';
import { loadFixture } from '../corpus/index';

describe('toMatchStreamInvariants', () => {
  it('fails on a buggy corpus fixture with the code and the issue url in the message', () => {
    const result = toMatchStreamInvariants(loadFixture('21548', 'buggy.jsonl'));
    expect(result.pass).toBe(false);
    const message = result.message();
    expect(message).toContain('INV-01');
    expect(message).toContain('https://github.com/vercel/ai/issues/21548');
  });

  it('passes on a fixed corpus fixture with the stream stats in the message', () => {
    const result = toMatchStreamInvariants(loadFixture('21548', 'fixed.jsonl'));
    expect(result.pass).toBe(true);
    expect(result.message()).toContain('7 chunks, 1 steps, 1 tool calls');
  });

  it('is wired on streamInvariantsVitestExtend for expect.extend', () => {
    expect(typeof streamInvariantsVitestExtend.toMatchStreamInvariants).toBe('function');
    expect(streamInvariantsVitestExtend.toMatchStreamInvariants).toBe(toMatchStreamInvariants);
  });
});
