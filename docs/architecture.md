# Architecture

How `ai-sdk-stream-invariants` turns a recorded UI message stream into violations. All paths are relative to the repository root.

## Pipeline

```
stream file (JSONL) ──> parseJsonlStream ──> UiMessageChunk[] ──> checkStream
                          src/adapters/jsonl.ts    │                src/core/invariants/evaluator.ts
                                                  │                  │
                                                  │                  ├── structural guard: isKnownChunkType
                                                  │                  │   (src/core/chunks.ts — the single
                                                  │                  │    source of truth for discriminators)
                                                  │                  └── UiStreamStateMachine
                                                  │                      src/core/invariants/state-machine.ts
                                                  │                      state keyed by (step, toolCallId)
                                                  │                      and (step, textId)
                                                  └──────────────> checkCompleteness
                                                                     src/core/completeness/differ.ts

source events file (JSONL or JSON array) ──> deriveExpectations ──> ToolLifecycleExpectation[]
                                             src/core/completeness/expectations.ts
```

The **validity** path is: JSONL text in, one chunk per line; every non-blank line is JSON-parsed and structural-guarded (failures become parse errors, collected exhaustively); the resulting `UiMessageChunk[]` is fed chunk by chunk into `UiStreamStateMachine.feed`, which returns violations as it goes. The **completeness** path is: source tool events (`on_tool_start` / `on_tool_end`) are paired into one expectation per `(step, toolCallId)`; the stream is independently scanned into observed lifecycles per `(step, toolCallId)`; the differ reports absent lifecycles (COMP-01), absent outputs (COMP-02) and unexpected lifecycles (COMP-03).

The CLI (`src/cli/commands/check.ts`) is the only module that prints: it runs validity, optionally runs completeness when `--source` is given, merges the reports (stable sort by chunk index), and maps to exit codes 0/1/2. Library modules return typed reports; nothing else in `src/` touches stdout.

## Why two oracles

Validity and completeness fail differently. [vercel/ai#21146](https://github.com/vercel/ai/issues/21146) and [vercel/ai#22806](https://github.com/vercel/ai/issues/22806) produce streams that violate no ordering rule whatsoever — chunks are well-formed, correctly ordered, and simply missing tool lifecycles the agent actually executed. No state machine over the stream alone can detect an absence; the only ground truth for "what should have been here" is the agent's own tool events. So the validity oracle stays a pure function of the stream (usable anywhere, no extra input), while the completeness oracle takes a second input and answers the question validity cannot. A stream can pass one and fail the other; the corpus records `buggyAloneValid: true` for exactly those fixtures.

## State machine details

### Step numbering

Steps are counted from the first `start-step` chunk and are 1-based. Chunks before any `start-step` belong to an implicit pre-step region: the state machine numbers it `-1` internally and reports it as `step: null` in violations, while the completeness differ counts it as step 0. Both oracles treat `(step, toolCallId)` as the identity of a tool lifecycle, so a `toolCallId` reused across steps is two lifecycles, not one (this is what [#18831](https://github.com/vercel/ai/issues/18831) is about).

### INV-05: input identity, not id equality

INV-05 (`ancestor-tool-resurrected`, [#11415](https://github.com/vercel/ai/issues/11415)) fires when a tool lifecycle for a `toolCallId` that already delivered output in an *earlier* step is re-emitted in a *later* step. Deciding "re-emitted" on `toolCallId` equality alone is wrong: the fixed variant of #18831 legitimately reuses a provider `toolCallId` across steps with *fresh arguments* (a real second invocation of the same tool). So a replay is confirmed by **input identity**: at `tool-input-available`, the machine computes `JSON.stringify([toolName ?? null, input ?? null])` and compares it against the signature recorded when the earlier lifecycle closed. Identical signature — same tool, same arguments, again — is an ancestor replay; a different signature is a new invocation. An id-only rule false-positives the 18831 fixed fixture (this is exactly how the corpus matrix initially went red; see [FAILURES.md](../FAILURES.md)).

Two consequences worth knowing. JSON key order is part of the signature, which is fine because a replay re-emits the identical value. And unserializable inputs (circular payloads, BigInt) throw inside `JSON.stringify`; the signature becomes `undefined`, the comparison never matches, and replay detection for that call is skipped rather than crashing the validator on hostile input.

### Eager INV-02

INV-02 (`tool-chunk-without-start`, [#18831](https://github.com/vercel/ai/issues/18831)) is emitted eagerly per chunk: the moment a `tool-input-delta` or `tool-input-available` references a `(step, toolCallId)` with no `tool-input-start` in that step, the violation is recorded and nothing can retract it. A `tool-input-start` arriving later cannot retroactively clear earlier deltas — and in the 18831 stream the deltas genuinely have no start, so deferring the check would risk missing the failure mode the invariant exists to catch.

### Error-variant chunks conclude lifecycles

`tool-input-error`, `tool-output-error` and `tool-output-denied` mark a lifecycle as concluded. This matters on the completeness side: COMP-02 (`missing-tool-output`) does not fire when the UI was told the call failed, because a reported failure is not a silent drop. The validity side mirrors this: `tool-input-error` concludes the input phase so it does not also raise a spurious INV-03 at step close.

## The structural adapter

`src/adapters/ai-sdk.ts` (`isAiSdkChunk`, `coerceAiSdkChunks`) never imports the `ai` package at runtime. The protocol's discriminator set is enumerated structurally in `src/core/chunks.ts`, snapshot against `ai@6.0.348`'s published types, and the guard checks values against that set. The payoff: the validator has no runtime SDK dependency to conflict with whatever SDK version the caller embeds, and recorded streams from any 6.x SDK can be checked by this one tool. The cost — the discriminator set can lag the SDK — is the known limitation that unknown future chunk types are counted as `unknownChunks` (INV-11 in strict mode) instead of being validated.

There is a deliberate asymmetry between the layers: the *guard* rejects unknown chunk types outright (a line that parses as JSON but is not a known chunk is a parse error), while the *evaluator* tolerates them (`checkStream` accepts `UiMessageChunk[]` and only counts unknowns). The guard protects the protocol boundary; the evaluator stays useful for in-memory chunks whose types are wider than the snapshot.
