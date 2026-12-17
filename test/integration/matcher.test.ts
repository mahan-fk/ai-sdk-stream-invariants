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

  it('fails naming the json kind when the input is not an array', () => {
    const stringy = toMatchStreamInvariants('chunks?' as unknown as readonly unknown[]);
    expect(stringy.pass).toBe(false);
    expect(stringy.message()).toBe('expected an array of UI message stream chunks, got string');

    const nullish = toMatchStreamInvariants(null as unknown as readonly unknown[]);
    expect(nullish.pass).toBe(false);
    expect(nullish.message()).toBe('expected an array of UI message stream chunks, got null');
  });

  it('fails naming the index and the type problem of a non-chunk element', () => {
    const missingType = toMatchStreamInvariants([{ step: 1 }]);
    expect(missingType.pass).toBe(false);
    expect(missingType.message()).toBe(
      'chunk at index 0 is not a UI message stream chunk (missing type field)',
    );

    const unknownType = toMatchStreamInvariants([{ type: 'nonsense' }]);
    expect(unknownType.pass).toBe(false);
    expect(unknownType.message()).toBe(
      'chunk at index 0 is not a UI message stream chunk (unknown or malformed type "nonsense")',
    );
  });

  it('fails naming the json kind of a primitive element at its index', () => {
    const stream = loadFixture('21548', 'fixed.jsonl');
    const result = toMatchStreamInvariants([stream[0], 'oops']);
    expect(result.pass).toBe(false);
    expect(result.message()).toBe(
      'chunk at index 1 is not a UI message stream chunk (expected an object, got string)',
    );
  });
});
