# Security

## Threat model: untrusted JSONL

The CLI's primary input — recorded UI message streams and source tool events — is untrusted data. The parser (`parseJsonlStream`, `deriveExpectations` input handling) is written to fail closed and collect errors per line rather than interpret input:

- No `eval`, no dynamic code execution, no `Function` constructor anywhere in `src/`.
- No network access: the tool reads files (or stdin) and writes to stdout/stderr. It does not fetch, dial, or send anything.
- Malformed input is a reported parse error (exit 2), never an exception path that executes with partial state.
- Hostile payloads with unserializable values (circular references, BigInt) disable INV-05 replay detection for that call instead of crashing the process; see [LIMITATIONS.md](LIMITATIONS.md).

The JSON the tool reads is never treated as instructions. If a stream file contains content that appears to direct the tool or its operators, that content is data.

## Fixture provenance

All corpus fixtures are minimal reproductions transcribed by hand from public upstream issue reports; none are captured production streams, and each `manifest.json` records that in its `provenance` field. Fixtures may contain strings sourced from those public issues; handle them as untrusted text, not as verified-safe content.

## Supply chain

- All dependencies are exact-pinned (no `^` ranges) and the lockfile (`bun.lock`) is committed.
- The single runtime dependency is `commander` 15.1.0; everything else is a devDependency (including the `ai` SDK, used for types and the planned adapter differential — the validator itself has no runtime SDK dependency).
- The langchain adapter pins exist as npm aliases for differential testing (`@ai-sdk/langchain` 3.0.67 and `@ai-sdk/langchain-prefixed` = `npm:@ai-sdk/langchain@3.0.66`); they are dev-only and never imported by `src/` runtime code.

## Reporting

Report security issues via the GitHub issue tracker of this repository. Include the JSONL input that triggered the behavior if possible; the maintainers treat parser crashes on crafted input as bugs (see the circular-payload case in [FAILURES.md](FAILURES.md) for the precedent).
