# Limitations

Known limitations, accepted deliberately unless marked otherwise. Each entry names the consequence and where the behavior lives.

1. **Validity cannot catch well-formed-but-incomplete streams without source events.** [vercel/ai#21146](https://github.com/vercel/ai/issues/21146) and [vercel/ai#22806](https://github.com/vercel/ai/issues/22806) violate no ordering rule; only `checkCompleteness` with `--source` tool events detects them. This is the design's reason for having two oracles, not a defect — but it means a validity-only check passes those failure modes.

2. **Corpus fixtures are derived, not captured.** Every fixture is a minimal reproduction transcribed by hand from the public issue report; none is a captured production stream. Each `manifest.json` states this in its `provenance` field. Where a fix version could not be pinned, the manifest says so (`#11415` is labeled `unknown-Jan-2026-release`; `#22806` is closed without a fix and its `fixed.jsonl` is a normative reconstruction).

3. **The protocol snapshot is `ai@6.0.348`.** The discriminator set in `src/core/chunks.ts` follows that release's published types. Chunk types introduced later count as `unknownChunks` (INV-11 fires only in strict mode); the adapter is structural by design and does not track new SDK releases automatically.

4. **No branch-coverage metric.** bun 1.3.14 (the test runtime) reports lines and functions but not branches. The quality gate therefore enforces an 85% floor on lines and functions across all `src/` modules; a manual branch audit is documented in the test suites (`test/unit/differ.test.ts`, `test/unit/ai-sdk-adapter.test.ts`) as the compensating control.

5. **Adapter differential not yet wired end-to-end.** devDependencies pin `@ai-sdk/langchain` 3.0.66 (via the `@ai-sdk/langchain-prefixed` npm alias) and 3.0.67 for a planned differential replay, but no test or script drives both adapters through the same source events yet. The pins are preparation, not a working differential.

6. **INV-05 skips unserializable payloads.** The input signature is computed with `JSON.stringify`; circular references and BigInt values throw, the signature becomes `undefined`, and replay detection for that tool call is disabled — the validator does not crash on such input. A replay of a call with an unserializable input is therefore not flagged.

7. **Batch CLI only.** `stream-invariants check` validates a complete recorded stream (file or stdin). There is no incremental in-flight validation of a live stream yet; the state machine itself consumes chunks one at a time, but no public API exposes mid-stream checking.

8. **Memory-bounded parse.** `parseJsonlStream` splits the whole input on newlines and JSON-parses each line, so a single enormous line bounds peak memory. The tested bound is a 10 MB single line (see `test/adversarial/failure-modes.test.ts`); larger inputs are not characterized.
