# PROJECT_REVIEW.md — ai-sdk-stream-invariants

Internal engineering review. All numbers below were re-verified by executing the commands on 2026-12-18 (Bun 1.3.14, Linux); see the verification transcript at the end. This file is for the author and reviewers; the README is the public contract.

## 1. What the project is

A standalone validity and completeness checker for the Vercel AI SDK UI message stream protocol. It replays a recorded stream (JSONL) through an invariant state machine and, given the agent's source tool events, diffs the tool lifecycles the stream delivered against the ones the source required. v0.1.0, pre-release, no npm package, no external users. 19 commits, tag `v0.1.0`, LICENSE (MIT) present.

The one-line framing that survives every demo: **a valid stream is not a complete stream.** Issues #21146 and #22806 produced streams that violate no ordering rule while silently dropping tool calls; no state machine over the stream alone can detect an absence. That is why there are two oracles, not one bigger one.

## 2. Architecture

Three layers, each a pure module with no CLI knowledge:

| Layer | Modules | Responsibility |
| --- | --- | --- |
| Adapters | `src/adapters/jsonl.ts`, `src/adapters/ai-sdk.ts` | JSONL parsing (never fail-fast, every offending line collected), structural chunk guard/coercion against the discriminator snapshot |
| Core: validity | `src/core/invariants/definitions.ts`, `state-machine.ts`, `evaluator.ts` | 11 invariants (INV-01..INV-11) enforced by a state machine keyed by `(step, toolCallId)` and `(step, textId)` |
| Core: completeness | `src/core/completeness/expectations.ts`, `differ.ts` | pair `on_tool_start`/`on_tool_end` into per-`(step, toolCallId)` expectations; reconstruct the delivered lifecycles and diff them (COMP-01..03) |
| Consumers | `src/cli/index.ts`, `src/matcher/vitest.ts` | commander CLI (`check`), dependency-free Vitest matcher |

Data flow: `parseJsonlStream` → `checkStream` (validity, standalone) and `deriveExpectations(sourceEvents)` → `checkCompleteness` (opt-in via `--source`). A stream can pass validity and fail completeness; both reports are exposed separately by design.

## 3. Core abstractions

- **Structural chunk snapshot** (`src/core/chunks.ts`): the discriminator set is enumerated structurally against `ai@6.0.348` published types; the `ai` package is never imported at runtime, so the validator cannot conflict with the SDK version the caller embeds.
- **Keyed state machine**: lifecycles are keyed by `(step, toolCallId)`, not `toolCallId` alone — the #18831 fix legitimately reuses a provider id across steps with fresh arguments, and an id-only rule false-positives it (this was a real corpus-matrix failure during development; see FAILURES.md).
- **Input-identity signature for INV-05**: ancestor replays (#11415) are confirmed by comparing `JSON.stringify([toolName, input])` at `tool-input-available` against the signature recorded when the earlier lifecycle closed. Unserializable payloads skip detection instead of crashing.
- **`Result<T>` everywhere**: adapters and oracles report problems as values; the CLI maps them to exit codes (0 valid, 1 violations, 2 usage/parse).

## 4. Public API surface (`src/index.ts`)

`checkStream`, `checkCompleteness`, `deriveExpectations`, `parseJsonlStream`, `isAiSdkChunk`, `coerceAiSdkChunks`, `isKnownChunkType`, `mockStream`, `mockSourceEvents`, `INVARIANTS`, `getInvariant`, `toMatchStreamInvariants`, plus the shared types (`UiMessageChunk`, `SourceToolEvent`, `ToolLifecycleExpectation`, `CheckReport`, `Violation`, `Result`, `StreamStats`, `JsonlParseError`...). Note: `reconstructLifecycles` exists in `src/core/completeness/differ.ts` but is deliberately **not** re-exported from the barrel — import it deep only if you accept that surface may move.

## 5. Dependencies and runtime

- Runtime: `commander` 15.1.0 only.
- Dev: biome 2.6.11, typescript 7.0.2, fast-check 5.0.0, `@types/bun`, plus two exact-pinned npm aliases: `@ai-sdk/langchain` 3.0.67 (post-fix) and `@ai-sdk/langchain-prefixed` → `npm:@ai-sdk/langchain@3.0.66` (pre-fix). The aliases exist for the planned adapter differential (not yet wired; roadmap item, honestly labeled).
- Runtime requirement: Bun (CLI shebang and test runner). The library itself is plain TypeScript with no Bun-specific APIs.

## 6. Execution workflow

`stream-invariants check <streamFile> [--source eventsFile] [--format text|json] [--strict]`: parse every line (malformed JSON and unknown types reported per line, exit 2) → structural guard → validity oracle → (if `--source`) expectations → completeness diff → report on stdout, exit code carries the verdict. Stdin via `-`. Batch only; the state machine itself consumes chunk-by-chunk but no public API exposes mid-stream checking yet.

## 7. Key design decisions (full rationale in DECISIONS.md)

1. Two oracles, separately exposed — because #21146/#22806 are invisible to any ordering rule.
2. Structural adapter, no runtime `ai` dependency — version isolation at the cost of lag on new discriminators (INV-11 in strict mode).
3. INV-02 fires eagerly — a later `tool-input-start` cannot retroactively clear a delta-without-start; the #18831 stream is exactly deltas without a start.
4. INV-05 keys on input identity, not id alone — corpus-matrix-proven necessity.
5. Error-variant chunks conclude lifecycles — `tool-input-error`/`tool-output-error`/`tool-output-denied` suppress COMP-02 and a spurious INV-03; a reported failure is not a silent drop.
6. Derived-fixture provenance — every corpus fixture is a hand-transcribed minimal reproduction; `manifest.json` records it, and un-pinnable fix versions are labeled honestly (`#11415`: `unknown-Jan-2026-release`; `#22806`: `none-closed-without-fix`, its `fixed.jsonl` a normative reconstruction).

## 8. Testing discipline

299 tests / 4,701 `expect()` calls across 16 files, 0 failures. Corpus matrix: 17 tests asserting each buggy fixture fires its expected code and each fixed fixture does not. Property-based (fast-check): generated streams never crash the checker; valid streams validate. Adversarial: malformed JSONL, unknown types, circular references, BigInt, a 10 MB single line. CLI integration through `runCheck` without process spawns. Release gate (9 checks): biome, tsc, test floor 280, coverage >= 85% lines+functions (manual branch audit documented — bun emits no branch metric), corpus matrix, bench artifacts, hygiene, README sanity. CI: ubuntu-latest + macos-latest.

## 9. Evidence inventory

| Claim | What was measured | How | Environment | Deterministic | Synthetic / production |
| --- | --- | --- | --- | --- | --- |
| 299 tests, 0 fail, 4,701 expects | test suite | `bun test`, 2026-12-18 | Bun 1.3.14, Linux | yes (seeded properties) | n/a |
| Gate 9/9 green | release gate | `bun run gate`, 2026-12-18 | same | yes | n/a |
| `checkStream` medians 0.09 / 0.65 / 7.51 ms at 106 / 990 / 9,999 chunks | checker latency | 30 timed runs/workload, seed 20261216 (BENCHMARKS.md) | single machine | medians stable, timing is machine-relative | synthetic workloads |
| Throughput ~1.14M–1.51M chunks/s; `parseJsonlStream` ~152 MB/s | throughput | same harness | same | same | synthetic |
| `checkCompleteness` 1.8 ms at 9,999 chunks / 769 expectations | differ latency | same harness | same | same | synthetic |
| CLI cold start 35.1 ms (28-chunk fixture) | process startup | 5 runs, median | same | machine-relative | synthetic |
| 5 upstream bugs reproduced | corpus matrix | 17 tests over buggy/fixed fixture pairs | n/a | yes | fixtures are **synthetic reproductions** derived from real, closed public issues — not captured streams |
| All five corpus bugs in `@ai-sdk/langchain` | issue metadata | upstream GitHub issues, checked Dec 2026 | n/a | n/a | upstream fact |

No claim in the README derives from anything else. Throughput curves are explicitly non-monotonic; do not extrapolate beyond measured sizes.

## 10. Technical limitations (all deliberate; full list in LIMITATIONS.md)

Validity cannot catch well-formed-but-incomplete streams without source events. Corpus fixtures are derived, not captured. The snapshot follows `ai@6.0.348`. No branch-coverage metric exists (bun); a manual branch audit is the compensating control. The adapter differential is pinned but not wired. INV-05 skips unserializable payloads. Batch CLI only. Parse is memory-bounded at the tested 10 MB single line.

## 11. Integration scenarios

- **Adapter authors** (the corpus's own demographic): record streams from your adapter, pin the exact fixture that regressed, and gate it in CI.
- **App teams** on `useChat`-style UIs: assert a recorded production stream is complete before and after SDK upgrades.
- **CI**: `--format json` for machine consumption; exit code 1 fails the check.
- **Vitest users**: `toMatchStreamInvariants()` in existing suites without adding a dependency on this repo's test framework.

## 12. What a reviewer should challenge (and where the answer lives)

- "INV-05 via `JSON.stringify` — what about key order?" — accepted limitation: two semantically equal inputs with different key order are not matched; detection skips rather than false-fires (LIMITATIONS.md #6).
- "The corpus is one adapter; does this generalize?" — the invariants are protocol-level, the evidence base is `@ai-sdk/langchain`; say so when claiming reach (also the LinkedIn reserved-fact policy).
- "Why not validate against the live SDK types continuously?" — roadmap: adapter differential on the pinned 3.0.66/3.0.67 pair first.
- "Why is #22806's `fixed.jsonl` trustworthy?" — it is not a captured fix; it is a normative reconstruction, labeled as such in its manifest.
- "What did you get wrong first?" — FAILURES.md: INV-05 false-positived the 18831 fixed variant until input-identity keying; a circular payload crashed `JSON.stringify`; chunks after `finish` were silently accepted; commander 15's `helpDisplayed` code broke `--help` exit 0; `Bun.spawn` ignores `input`.

## 13. Verification transcript (2026-12-18)

```text
$ bun test
 299 pass / 0 fail / 4701 expect() calls / Ran 299 tests across 16 files. [709ms]

$ bun run gate
 ... [PASS] x9 ...
GATE PASSED — all checks green.

$ bun src/cli/index.ts check test/corpus/18831/buggy.jsonl
INV-02 tool-chunk-without-start ... chunk=14 ... / INV-02 ... chunk=15 ...
2 violations found / completeness not checked: no --source events file given  (exit 1)
```
