# ai-sdk-stream-invariants

Standalone validity and completeness checker for the Vercel AI SDK UI message stream protocol. It records a stream as JSONL, replays it through a state machine that enforces the protocol's ordering and lifecycle invariants, and — given the agent's source tool events — diffs the tool lifecycles the stream delivered against the ones the source required.

## Problem

UI message streams fail silently. The final message renders, nothing throws, and a tool call is simply gone. Five real, closed upstream bugs behave exactly this way:

- [vercel/ai#18831](https://github.com/vercel/ai/issues/18831) — a `toolCallId` reused across LangGraph steps suppresses the second `tool-input-start` while its deltas and output still arrive (fixed in `@ai-sdk/langchain` 3.0.67).
- [vercel/ai#21146](https://github.com/vercel/ai/issues/21146) — values-only streams (nostream tag) drop `tool-input-start` and `tool-output-available` for completed tool calls (fixed in 3.0.107).
- [vercel/ai#21548](https://github.com/vercel/ai/issues/21548) — `tool-output-available` emitted before any `tool-input-start` for a bare ToolMessage (fixed in 3.0.119).
- [vercel/ai#22806](https://github.com/vercel/ai/issues/22806) — direct model streams drop tool chunks entirely during UI conversion (closed without a fix).
- [vercel/ai#11415](https://github.com/vercel/ai/issues/11415) — multi-turn conversations re-emit an ancestor's tool lifecycle in a later step, orphaning the AIMessage.

Two of these — [#21146](https://github.com/vercel/ai/issues/21146) and [#22806](https://github.com/vercel/ai/issues/22806) — produce streams that are **well-formed but incomplete**: they pass every ordering rule while silently dropping tool calls. A validity checker alone cannot catch them, which is why this tool also has a completeness oracle that compares the stream against the agent's source events. That split is the reason this project exists.

## What it does

Two oracles. The **validity oracle** (`checkStream`) answers "is the stream well-formed?": it feeds each chunk through a structural guard, then a state machine keyed by `(step, toolCallId)` and `(step, textId)` that enforces eleven ordering and lifecycle invariants. The **completeness oracle** (`checkCompleteness`) answers "does the stream carry every tool lifecycle the agent's source events require?": it derives one expected lifecycle per `(step, toolCallId)` from `on_tool_start` / `on_tool_end` events, reconstructs the lifecycles the stream actually delivered, and diffs the two. A stream can pass validity and fail completeness (silently dropped tool calls), so both are exposed separately.

## Invariants

Validity codes (INV) are enforced by the state machine; completeness codes (COMP) by the differ. `INV-11` fires only in strict mode (`--strict` / `strictUnknown: true`).

| Code | Name | Fires when | Issue |
| --- | --- | --- | --- |
| INV-01 | `tool-output-before-input` | `tool-output-available` for a `(step, toolCallId)` with no open `tool-input-start` in that step | [#21548](https://github.com/vercel/ai/issues/21548) |
| INV-02 | `tool-chunk-without-start` | `tool-input-delta` / `tool-input-available` referencing a `(step, toolCallId)` whose `tool-input-start` was never emitted in that step | [#18831](https://github.com/vercel/ai/issues/18831) |
| INV-03 | `tool-input-never-available` | `tool-input-start` opened but no `tool-input-available` before the step closes (`finish-step` or `finish`) | — |
| INV-04 | `duplicate-tool-input-start` | `tool-input-start` for a `(step, toolCallId)` already opened or already input-available in the same step | — |
| INV-05 | `ancestor-tool-resurrected` | tool lifecycle chunks for a `toolCallId` already closed in an earlier step re-emitted in a later step of the same stream | [#11415](https://github.com/vercel/ai/issues/11415) |
| INV-06 | `step-not-closed-finish-order` | `finish-step` while parts of that step are still open; `finish` while any step is open; `finish` before any `finish-step`; `finish` emitted twice | — |
| INV-07 | `chunks-after-error` | any chunk after `error` (error terminates the stream) | — |
| INV-08 | `text-delta-outside-text` | `text-delta`/`text-end` without a matching open `text-start` (same step, same id); `text-start` twice for the same id in one step | — |
| INV-09 | `tool-input-delta-after-available` | `tool-input-delta` after that tool call reached `tool-input-available` in the same step | — |
| INV-10 | `chunk-before-start` | any non-start chunk before the leading `start` chunk | — |
| INV-11 | `unknown-chunk-type` | unknown chunk type (strict mode only) | — |
| COMP-01 | `missing-tool-lifecycle` | an expected `(step, toolCallId)` is absent from the stream entirely | [#21146](https://github.com/vercel/ai/issues/21146), [#22806](https://github.com/vercel/ai/issues/22806) |
| COMP-02 | `missing-tool-output` | input arrived but no `tool-output-available` followed, and nothing (tool error chunks, stream error) explains the absence | — |
| COMP-03 | `unexpected-tool-lifecycle` | the stream delivered a lifecycle with no matching source event | — |

## Quickstart

Install from source (the package is not yet on npm; bun is required for the CLI entry):

```bash
git clone <this-repo> ai-sdk-stream-invariants
cd ai-sdk-stream-invariants
bun install
```

Check a recorded stream against the invariants:

```bash
bun src/cli/index.ts check test/corpus/18831/buggy.jsonl
```

Expected output (exit code 1):

```text
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=14 step=2 toolCallId=call_1 — tool-input-delta for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=15 step=2 toolCallId=call_1 — tool-input-available for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
2 violations found
completeness not checked: no --source events file given
```

Add `--source` to also check completeness against the agent's tool events, catching the well-formed-but-incomplete failures:

```bash
bun src/cli/index.ts check test/corpus/21146/buggy.jsonl --source test/corpus/21146/source-events.jsonl
```

```text
COMP-01 missing-tool-lifecycle issue=https://github.com/vercel/ai/issues/21146 chunk=6 step=1 toolCallId=call_1 — missing tool lifecycle: source events report tool "get_weather" (toolCallId "call_1") in step 1, but the stream never references that toolCallId in that step (silently dropped tool call, cf. vercel/ai#21146 and vercel/ai#22806)
1 violation found (0 validity, 1 completeness)
```

Full usage:

```text
stream-invariants check <streamFile> [--source <eventsFile>] [--format text|json] [--strict]
```

- `<streamFile>` — JSONL stream file (one chunk per line), or `-` to read stdin (e.g. `cat stream.jsonl | bun src/cli/index.ts check -`).
- `--source <eventsFile>` — source tool events: JSONL of `on_tool_start` / `on_tool_end` objects, or a JSON array file. Enables completeness checking.
- `--format json` — machine-readable report on stdout.
- `--strict` — report unknown chunk types as violations (INV-11).

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | valid stream (and complete, when `--source` is given) |
| 1 | violations found (report on stdout) |
| 2 | usage error, unreadable file, or malformed input (every offending line is reported) |

## Using as a library

```ts
import { checkStream, parseJsonlStream } from 'ai-sdk-stream-invariants';

const parsed = parseJsonlStream(text); // every offending line is collected, never fail-fast
if (!parsed.ok) {
  for (const error of parsed.error) console.error(`line ${error.line}: ${error.message}`);
} else {
  const report = checkStream(parsed.value); // validity only
  console.log(report.valid, report.stats, report.violations);
}
```

```ts
import { checkCompleteness, deriveExpectations, type SourceToolEvent } from 'ai-sdk-stream-invariants';

const events: SourceToolEvent[] = [
  { type: 'on_tool_start', step: 1, toolCallId: 'call_1', toolName: 'get_weather' },
  { type: 'on_tool_end', step: 1, toolCallId: 'call_1', toolName: 'get_weather' },
];
const expected = deriveExpectations(events);
if (expected.ok) {
  const report = checkCompleteness(streamChunks, expected.value); // completeness only
  console.log(report.valid, report.violations);
}
```

`checkStream` takes `readonly UiMessageChunk[]` and an optional `{ strictUnknown?: boolean }`; `checkCompleteness` takes the chunks plus the expectations from `deriveExpectations`. Unknown values from parsed JSON can be structurally guarded with `isAiSdkChunk` / `coerceAiSdkChunks`.

## Vitest matcher

The matcher is delivered without importing Vitest, so consumers on Vitest can extend `expect` while this repo keeps testing with `bun:test`:

```ts
import { streamInvariantsVitestExtend } from 'ai-sdk-stream-invariants/src/matcher/vitest';

expect.extend(streamInvariantsVitestExtend);
expect(recordedChunks).toMatchStreamInvariants();
```

The matcher structural-guards each chunk (the same guard `parseJsonlStream` applies), then runs the validity oracle. Completeness needs its own source-events input and is intentionally not folded in.

## Corpus

`test/corpus/` holds one directory per upstream issue with `buggy.jsonl`, `fixed.jsonl` (and `source-events.jsonl` where the failure needs source events) plus a `manifest.json` recording provenance and expected codes. Every fixture is a minimal reproduction transcribed by hand from the public issue report — they are not captured production streams.

| Issue | Bug shape | fixedIn | Expected code |
| --- | --- | --- | --- |
| [#18831](https://github.com/vercel/ai/issues/18831) | reused `toolCallId` suppresses the second `tool-input-start` | `@ai-sdk/langchain` 3.0.67 | INV-02 |
| [#21146](https://github.com/vercel/ai/issues/21146) | values-only streams drop tool lifecycle chunks | 3.0.107 | COMP-01 (needs `--source`) |
| [#21548](https://github.com/vercel/ai/issues/21548) | tool output before tool input | 3.0.119 | INV-01 |
| [#22806](https://github.com/vercel/ai/issues/22806) | direct model streams drop tool chunks | closed without a fix | COMP-01 (needs `--source`) |
| [#11415](https://github.com/vercel/ai/issues/11415) | ancestor lifecycle replayed in a later step | unknown (Jan 2026, 2.0.x era; honestly labeled in the manifest) | INV-05 |

## Benchmarks

Seed 20261216, bun 1.3.14, Intel Xeon, `ai` 6.0.348; medians over 30 runs (see [BENCHMARKS.md](BENCHMARKS.md)).

| Workload | Chunks | Median | Throughput (median) | Throughput (p95) |
| --- | --- | --- | --- | --- |
| `checkStream` small | 106 | 0.09 ms | ~1.14M chunks/s | ~1.55M chunks/s |
| `checkStream` medium | 990 | 0.65 ms | ~1.51M chunks/s | ~1.80M chunks/s |
| `checkStream` large | 9,999 | 7.51 ms | ~1.33M chunks/s | ~1.48M chunks/s |
| `checkCompleteness` (9,999 chunks, 769 expectations) | 9,999 | 1.8 ms | — | — |
| `parseJsonlStream` | 9,999 | 4.36 ms | ~152 MB/s | ~163 MB/s |
| CLI cold start (28-chunk fixture) | 28 | 35.1 ms | — | — |

These are single-machine numbers for orientation, not a benchmark of the AI SDK itself. Full methodology and the raw table: [BENCHMARKS.md](BENCHMARKS.md).

## Limitations

- Validity cannot catch well-formed-but-incomplete streams without source events — that failure mode needs `--source`.
- Corpus fixtures are hand-derived reproductions, not captured production streams.
- The protocol snapshot follows `ai@6.0.348`; future chunk discriminators are counted as unknown (INV-11 in strict mode).
- INV-05 skips unserializable payloads (circular, BigInt): replay detection is disabled for those, not crashed.
- The CLI is batch-only; there is no incremental in-flight validation.

All eight known limitations: [LIMITATIONS.md](LIMITATIONS.md).

## Roadmap

- Adapter differential replay: run the same source events through `@ai-sdk/langchain` 3.0.66 and 3.0.67 (already pinned as npm aliases in devDependencies) and assert the invariants distinguish the two.
- Incremental in-flight validation: consume a live stream chunk by chunk instead of post-hoc JSONL.
- npm publish of the package.
- A JSON schema for the machine-readable report (`--format json`).

## Links

- [docs/architecture.md](docs/architecture.md) — pipeline, oracle split, INV-05 input identity, step numbering.
- [DECISIONS.md](DECISIONS.md) — dated engineering decisions, including an authorship caveat about the #18831 fix.
- [LIMITATIONS.md](LIMITATIONS.md) — known limitations.
- [FAILURES.md](FAILURES.md) — real failures hit while building this, and what each taught.
- [BENCHMARKS.md](BENCHMARKS.md) — methodology and raw numbers.
- [SECURITY.md](SECURITY.md) — threat model for untrusted JSONL and supply chain.
- [CHANGELOG.md](CHANGELOG.md) — release history.
