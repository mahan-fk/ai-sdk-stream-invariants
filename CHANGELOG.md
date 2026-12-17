# Changelog

## 0.1.0 — 2026-12-16

Initial release.

### Features

- Validity oracle: `checkStream` enforces eleven ordering and lifecycle invariants (INV-01 through INV-11) over a UI message stream, via a state machine keyed by `(step, toolCallId)` and `(step, textId)`. INV-11 (unknown chunk type) fires only in strict mode.
- Completeness oracle: `deriveExpectations` pairs `on_tool_start` / `on_tool_end` source events into per-`(step, toolCallId)` lifecycle expectations; `checkCompleteness` diffs them against the lifecycles the stream actually delivered (COMP-01 missing lifecycle, COMP-02 missing output, COMP-03 unexpected lifecycle). This is the only oracle that catches well-formed-but-incomplete streams (vercel/ai#21146, #22806).
- Structural AI SDK adapter: `isAiSdkChunk` / `coerceAiSdkChunks` guard unknown values against the chunk discriminator set without importing the `ai` package at runtime.
- JSONL input: `parseJsonlStream` collects every offending line (never fail-fast), 1-based line numbers.
- CLI: `stream-invariants check <file.jsonl>` with `--source <events.jsonl>`, `--format text|json`, `--strict`, and stdin via `-`. Exit codes: 0 clean, 1 violations, 2 usage/parse error.
- Vitest matcher: `streamInvariantsVitestExtend` / `toMatchStreamInvariants()`, delivered without a Vitest dependency.

### Corpus

Five upstream bug reproductions under `test/corpus/`, each with a manifest recording provenance (hand-transcribed minimal reproductions, not captured streams) and expected codes: vercel/ai#18831 (INV-02), #21146 (COMP-01, needs source), #21548 (INV-01), #22806 (COMP-01, needs source; closed upstream without a fix), #11415 (INV-05; fix version honestly labeled unknown).

### Quality

- 285 tests across 16 files; 100% lines and functions coverage on all `src/` modules (bun 1.3.14 has no branch metric; a manual branch audit is documented in the test suites).
- Benchmarks (seed 20261216, bun 1.3.14, Intel Xeon): `checkStream` ~1.14M chunks/s at 106 chunks, ~1.51M at 990, ~1.33M at 9,999 (p95 ~1.48M); `checkCompleteness` 1.8 ms median on 9,999 chunks with 769 expectations; `parseJsonlStream` ~152 MB/s; CLI cold start ~35 ms. See [BENCHMARKS.md](BENCHMARKS.md).
