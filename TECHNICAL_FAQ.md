# TECHNICAL_FAQ.md — ai-sdk-stream-invariants

Anticipated technical questions, answered from the implementation. Interview-grade: every answer names where in the code or docs the claim lives.

## Why key the state machine by `(step, toolCallId)` instead of `toolCallId` alone?

Because a provider `toolCallId` legitimately repeats across steps. The post-fix #18831 stream reuses `call_1` in step 2 with fresh arguments — correct behavior. An id-only rule false-positives it (the corpus matrix was red on `18831/fixed.jsonl` with four INV-05s until the keying changed), and an id-only ancestor rule would flag the exact stream the upstream fix produced. Steps count from the first `start-step`, 1-based; the pre-step region is reported as `step: null` in violations and step 0 in the differ (documented divergence, DECISIONS.md).

## Why a state machine instead of zod/ajv schema validation?

Because INV-01..INV-10 are statements about *sequences* of chunks, not about any single object. A schema can check that a `tool-input-delta` is shaped correctly; it cannot check that the `(step, toolCallId)` it references has an open `tool-input-start`. The SDK's own `messageMetadataSchema` is the right use of zod; cross-chunk state is not schema territory.

## How does the completeness oracle know what the stream "should" have said?

From a second input: the agent's source tool events (`on_tool_start` / `on_tool_end`). `deriveExpectations` pairs them into one expected lifecycle per `(step, toolCallId)`; the differ reconstructs what the stream actually delivered and diffs the two. Ground truth is the agent's own record of what it did — which is also the honest ceiling: if the source events lie, completeness trusts them.

## What does INV-02 catch that COMP-01 cannot, and vice versa?

INV-02 catches a *malformed reference*: deltas and an output for a tool call whose `tool-input-start` was never emitted in that step (#18831 — the reducer still consumes it, but the call is unusable). COMP-01 catches *absence*: #21146 and #22806 produce streams where nothing malformed exists at all; the tool call is simply gone. A validity checker passes those; that asymmetry is the project's reason to exist.

## Why is INV-05 based on `JSON.stringify([toolName, input])`?

Ancestor replay (#11415) is only a hazard when the *same call* re-fires in a later step. The signature at `tool-input-available` is compared against the signature recorded when the earlier lifecycle closed. Id equality is too weak (see first question); full structural equality of unserializable inputs is impossible, so unserializable payloads (circular, BigInt) get no signature and detection is skipped rather than crashed — an explicit limitation, not a hidden one.

## Are the corpus fixtures captured production streams?

No. Every fixture is a minimal reproduction transcribed by hand from the public issue report; every `manifest.json` says so in its `provenance` field. Where a fix version could not be pinned, the manifest says that too: #11415 is `unknown-Jan-2026-release` (PR #11417 merged 2026-01-05, but no verifiable `@ai-sdk/langchain` release; 3.0.19 was checked and rejected), and #22806 is `none-closed-without-fix` — its `fixed.jsonl` is a normative reconstruction, not the output of any shipped release.

## What happens on a chunk type the snapshot does not know?

Two different policies, deliberately. At the parse boundary (`parseJsonlStream`, `isAiSdkChunk`), an unknown type is a per-line error and the CLI exits 2 — at the protocol edge you want noise reported. Inside the evaluator, unknown chunks are counted (`unknownChunks` stat) and only become a violation under `--strict` (INV-11) — once you have a parsed stream, you want the rest of the analysis to continue. The CLI distinguishes malformed JSON from protocol-unknown types by message.

## Why is there no runtime dependency on the `ai` package?

The chunk model is a structural snapshot against `ai@6.0.348` types. Embedding the real package would couple the validator to the SDK version the caller uses (or force two copies). The cost is explicit: chunk types introduced after 6.0.348 count as unknown until the snapshot is updated.

## How do I add a new invariant?

Add the definition to `src/core/invariants/definitions.ts` (code, name, fires-when text), teach the state machine the transition, add unit tests in `test/unit/`, and — if you have a fixture that exercises it — a corpus-matrix entry asserting the buggy fixture fires it and the fixed one does not. Keep the rule greppable: the id format (INV-xx) is the contract CI greps for.

## The repo tests with `bun:test` but ships a Vitest matcher. Why?

Consumers on Vitest should not have to adopt this repo's runtime. `streamInvariantsVitestExtend` is written against the documented matcher shape (`{ pass, message }`) without importing Vitest, so it adds no dependency and works with the consumer's version. Completeness is intentionally not folded into the matcher: it needs its own source-events input.

## What can this tool not catch?

Client reducer behavior, UI rendering, and transport (SSE framing, HTTP status, retries) — it sees only the recorded chunk sequence. Content correctness (a complete stream whose tool output is wrong) — completeness compares against source events, not against truth. Version drift — the snapshot follows 6.0.348. INV-05 on unserializable inputs (above). And a validity-only run on a #21146-shaped stream — that is not a gap to fix but the two-oracle design constraint.

## Why does the authorship caveat exist?

The #18831 fix landed via PR #18837 authored by `ai-sdk-factory[bot]`. The corpus frames these as "five real upstream bugs" reproduced as fixtures — nothing more. Before any public statement connecting the issues or fixes to personal authorship, the repository owner must verify their own PR-to-issue mapping against the upstream repo (DECISIONS.md, final section).

## What did building it get wrong first?

Recorded in FAILURES.md: INV-05 false-positived the 18831 fixed variant (keying lesson); a circular payload crashed `JSON.stringify` (now guarded, detection skipped); chunks after `finish` were silently accepted until the `finishSeen` guard; commander 15's `helpDisplayed` error code made `--help` exit 2 until mapped explicitly; a BOM-only line is ECMAScript whitespace and is skipped (documented, kept); `Bun.spawn` ignores its `input` option (write to `child.stdin` instead); an early chart template-literal emitted malformed SVG; arrays produced the wrong parse error until an explicit `Array.isArray` rejection; `bun test` exits 1 with zero test files.

## What is next on the roadmap?

The adapter differential: run the same source events through the pinned `@ai-sdk/langchain` 3.0.66 and 3.0.67 (already installed as npm aliases) and assert the invariants distinguish the two. Then incremental in-flight validation, npm publish, and a JSON schema for `--format json` reports.
