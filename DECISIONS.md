# Decisions

Dated engineering decisions for `ai-sdk-stream-invariants`. All dates 2026-12-16 unless noted. Each entry records the decision, the reason, and where the consequences live.

## 2026-12-16

### Two-oracle split (validity + completeness)

`checkStream` answers "is the stream well-formed?"; `checkCompleteness` answers "does the stream carry every tool lifecycle the source events require?". They are separate entry points, not one combined check. The reason is [vercel/ai#21146](https://github.com/vercel/ai/issues/21146) and [vercel/ai#22806](https://github.com/vercel/ai/issues/22806): those streams are well-formed but incomplete, and no state machine over the stream alone can detect an absence. Only a second input (the agent's tool events) provides ground truth for "what should have been here". Validity stays usable standalone; completeness is opt-in via `--source`.

### Structural adapter, no runtime `ai` dependency

`src/adapters/ai-sdk.ts` never imports the `ai` package. The chunk discriminator set is enumerated structurally in `src/core/chunks.ts` (snapshot against `ai@6.0.348`'s published types). The validator therefore does not conflict with any SDK version the caller embeds. The accepted cost: future discriminators lag the snapshot and are counted as `unknownChunks` (INV-11 in strict mode).

### Steps are 1-based; the pre-step region is `null` (validity) / step 0 (completeness)

Steps count from the first `start-step` chunk, 1-based. Chunks before any `start-step` fall in an implicit pre-step region: the state machine numbers it `-1` internally and reports `step: null` in violations; the differ counts it as step 0. Documented in both modules and in [docs/architecture.md](docs/architecture.md).

### INV-02 is emitted eagerly

`tool-input-delta` / `tool-input-available` referencing a `(step, toolCallId)` with no `tool-input-start` in that step fires INV-02 at that chunk, immediately. A later `tool-input-start` cannot retroactively clear it — the [#18831](https://github.com/vercel/ai/issues/18831) stream is exactly deltas without a start.

### INV-05 keys on input identity, not the id alone

Ancestor replays ([#11415](https://github.com/vercel/ai/issues/11415)) are confirmed by comparing `JSON.stringify([toolName, input])` at `tool-input-available` against the signature recorded when the earlier lifecycle closed. An id-only rule false-positives the fixed variant of #18831, which legitimately reuses a provider `toolCallId` across steps with fresh arguments — until this rule landed, the corpus matrix flagged `test/corpus/18831/fixed.jsonl` with four INV-05s and was red. Story in [FAILURES.md](FAILURES.md).

### Error-variant chunks conclude lifecycles

`tool-input-error`, `tool-output-error` and `tool-output-denied` conclude a lifecycle: COMP-02 does not fire when the UI was told the call failed, and `tool-input-error` suppresses a spurious INV-03 at step close. A reported failure is not a silent drop.

### Extensionless TypeScript imports

Imports use `from '../core/chunks'` without file extensions. Both consumers (`bun`, which resolves extensions itself, and `tsc --noEmit` with this repo's tsconfig) accept that style, so the sources stay framework-idiomatic instead of switching to `.ts` extensions for one tool.

### `bun:test` internally, structural Vitest matcher externally

The repo tests with `bun:test` and does not add a second test framework. Consumers on Vitest get `streamInvariantsVitestExtend`, which is written against the documented matcher shape (`{ pass, message }`) without importing Vitest. Documented in [docs/architecture.md](docs/architecture.md) and `src/matcher/vitest.ts`.

### npm aliases pin 3.0.66 / 3.0.67 for the planned differential

devDependencies install `@ai-sdk/langchain: 3.0.67` (post-fix) and `@ai-sdk/langchain-prefixed: npm:@ai-sdk/langchain@3.0.66` (pre-fix), both exact-pinned. They exist for the planned adapter differential (same source events through both versions; the invariants must distinguish them). The differential is not yet wired end-to-end — see [LIMITATIONS.md](LIMITATIONS.md) and the roadmap.

### Derived-fixture provenance policy

Every corpus fixture is a minimal reproduction transcribed by hand from the public issue report; none is a captured production stream. Every `manifest.json` says so in its `provenance` field. Where a fix version could not be pinned, the manifest says so honestly: [#11415](https://github.com/vercel/ai/issues/11415) is labeled `unknown-Jan-2026-release` (PR [#11417](https://github.com/vercel/ai/pull/11417) merged 2026-01-05, but no `@ai-sdk/langchain` release could be verified; 3.0.19 was checked and rejected — the versions published 2026-01-05/06 were 2.0.7 through 2.0.15). [#22806](https://github.com/vercel/ai/issues/22806) is labeled `none-closed-without-fix`; its `fixed.jsonl` is a normative reconstruction, not the output of any shipped release.

### `skipLibCheck` for third-party `.d.ts`

tsconfig sets `skipLibCheck: true`. Third-party type declarations (including the two nested `ai` copies under the langchain adapters) are not type-checked by this repo. Rationale and the nested-copies situation are recorded in the scaffold notes; the tradeoff is accepted because the validator's own types are structural.

### Guard rejects unknown types; evaluator accepts them

`parseJsonlStream` / `isAiSdkChunk` reject values whose `type` is not in the discriminator set — at the protocol boundary, an unknown type is a parse error, reported per line. `checkStream` in the evaluator, by contrast, counts unknown chunks (`unknownChunks` stat, INV-11 only when `strictUnknown` is set) and keeps going. The CLI distinguishes malformed JSON from protocol-unknown types by message text. Documented in both adapters and [docs/architecture.md](docs/architecture.md).

### 1-based JSONL line numbers, 0-based coerce indexes (documented divergence)

`parseJsonlStream` reports 1-based physical line numbers (blank lines count). `coerceAiSdkChunks` reports the 0-based array index of the failing value as the `line` field of its `JsonlParseError`, mirroring the error shape. The divergence is documented in `src/adapters/ai-sdk.ts` so callers do not misuse one for the other.

### Placeholder test, to be removed before release

`test/scaffold.test.ts` is a one-assertion placeholder created because `bun test` exits 1 when there are zero test files (see [FAILURES.md](FAILURES.md)). Real suites now exist; the placeholder is removed before release so the published tree carries no scaffolding.

## Authorship caveat (read before any public claim)

The [#18831](https://github.com/vercel/ai/issues/18831) fix merged via PR [vercel/ai#18837](https://github.com/vercel/ai/pull/18837), authored by `ai-sdk-factory[bot]`. This repository frames the corpus as "five real upstream bugs" and makes **no personal authorship claim** about any upstream fix. Before making any public statement connecting these issues, fix PRs, or releases to personal authorship, the repository owner must personally verify their own PR-to-issue mapping against the upstream repository. The manifests record upstream facts only; they are not evidence of anyone's contribution.
