// The barrel is the documented public API; every function the README and CLI
// surface rely on must survive refactors of src/ internals.
import { describe, expect, it } from 'bun:test';
import * as api from '../../src/index';

describe('public api wiring', () => {
  it('exports every documented function from the barrel', () => {
    const documented = {
      checkStream: api.checkStream,
      checkCompleteness: api.checkCompleteness,
      deriveExpectations: api.deriveExpectations,
      parseJsonlStream: api.parseJsonlStream,
      mockStream: api.mockStream,
      mockSourceEvents: api.mockSourceEvents,
      toMatchStreamInvariants: api.toMatchStreamInvariants,
      isKnownChunkType: api.isKnownChunkType,
      coerceAiSdkChunks: api.coerceAiSdkChunks,
      isAiSdkChunk: api.isAiSdkChunk,
      getInvariant: api.getInvariant,
    };
    for (const [name, exported] of Object.entries(documented)) {
      expect(typeof exported, `${name} must be exported as a function`).toBe('function');
    }
  });

  it('exports the INVARIANTS table with all eleven codes', () => {
    expect(Array.isArray(api.INVARIANTS)).toBe(true);
    expect(api.INVARIANTS.length).toBe(11);
  });
});
