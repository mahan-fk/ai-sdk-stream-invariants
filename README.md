# ai-sdk-stream-invariants

Validity and completeness checker for the Vercel AI SDK UI message stream: 11 invariants + a completeness oracle.

**Status:** v0.1.0, pre-release. Not yet published to npm; no external users. Install from source (below). Source: https://github.com/mahan-fk/ai-sdk-stream-invariants

`ai-sdk-stream-invariants` is a standalone checker for the Vercel AI SDK UI message stream protocol. It takes a recorded stream (JSONL, one chunk per line), replays it through a state machine that enforces the protocol's ordering and lifecycle invariants, and — given the agent's source tool events — diffs the tool lifecycles the stream delivered against the ones the source required. It ships as a CLI (`stream-invariants check`), a TypeScript library (`checkStream`, `checkCompleteness`, and friends), and a dependency-free Vitest matcher (`toMatchStreamInvariants()`). A valid stream is not a complete stream: this tool checks both properties.

## The problem in one command

```bash
$ bun src/cli/index.ts check test/corpus/18831/buggy.jsonl
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=14 step=2 toolCallId=call_1 — tool-input-delta for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=15 step=2 toolCallId=call_1 — tool-input-available for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
2 violations found
completeness not checked: no --source events file given
```

That stream renders fine in a chat UI; a reducer consumes it without complaint. A `toolCallId` reused across LangGraph steps suppresses the second `tool-input-start` while its deltas and output still arrive ([vercel/ai#18831](https://github.com/vercel/ai/issues/18831), fixed in `@ai-sdk/langchain` 3.0.67). It is one of five real, closed upstream bugs — reproduced as fixtures in `test/corpus/` — where the stream fails silently: the final message renders, nothing throws, and a tool call is simply gone.

Two of those five — [#21146](https://github.com/vercel/ai/issues/21146) and [#22806](https://github.com/vercel/ai/issues/22806) — produce streams that are **well-formed but incomplete**: they pass every ordering rule while silently dropping tool calls. A validity checker alone cannot catch them, which is why this tool also has a completeness oracle that compares the stream against the agent's source events. That split is the reason this project exists.

## Installation

Install from source (the package is not yet on npm):

```bash
git clone https://github.com/mahan-fk/ai-sdk-stream-invariants ai-sdk-stream-invariants
cd ai-sdk-stream-invariants
bun install
```

Requirements: [Bun](https://bun.sh) (the CLI entry is `#!/usr/bin/env bun`; `bun` is also the test runtime). There is no runtime dependency on the `ai` package — the chunk model is a structural snapshot (see [DECISIONS.md](DECISIONS.md)); the single runtime dependency is `commander` 15.1.0.

## Quick start

Check a recorded stream against the invariants (exit code 1 on violations — this is the transcript from a real run):

```bash
$ bun src/cli/index.ts check test/corpus/18831/buggy.jsonl
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=14 step=2 toolCallId=call_1 — tool-input-delta for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
INV-02 tool-chunk-without-start issue=https://github.com/vercel/ai/issues/18831 chunk=15 step=2 toolCallId=call_1 — tool-input-available for tool call "call_1" references a step 2 call whose tool-input-start was never emitted in that step
2 violations found
completeness not checked: no --source events file given

$ echo $?
1
```

The same stream with the fix applied passes:

```bash
$ bun src/cli/index.ts check test/corpus/18831/fixed.jsonl
OK: 20 chunks, 2 steps, 2 tool calls
completeness not checked: no --source events file given

$ echo $?
0
```

Add `--source` to also check completeness against the agent's tool events — this is what catches the well-formed-but-incomplete failures:

```bash
$ bun src/cli/index.ts check test/corpus/21146/buggy.jsonl --source test/corpus/21146/source-events.jsonl
COMP-01 missing-tool-lifecycle issue=https://github.com/vercel/ai/issues/21146 chunk=6 step=1 toolCallId=call_1 — missing tool lifecycle: source events report tool "get_weather" (toolCallId "call_1") in step 1, but the stream never references that toolCallId in that step (silently dropped tool call, cf. vercel/ai#21146 and vercel/ai#22806)
1 violation found (0 validity, 1 completeness)

$ echo $?
1
```

## What it does

Two oracles. The **validity oracle** (`checkStream`) answers "is the stream well-formed?": it feeds each chunk through a structural guard, then a state machine keyed by `(step, toolCallId)` and `(step, textId)` that enforces eleven ordering and lifecycle invariants. The **completeness oracle** (`checkCompleteness`) answers "does the stream carry every tool lifecycle the agent's source events require?": it derives one expected lifecycle per `(step, toolCallId)` from `on_tool_start` / `on_tool_end` events, reconstructs the lifecycles the stream actually delivered, and diffs the two. A stream can pass validity and fail completeness (silently dropped tool calls), so both are exposed separately.

```mermaid
flowchart LR
  S["recorded stream\n(buggy.jsonl)"] --> P["parseJsonlStream\n(collect every bad line)"]
  P --> V["validity oracle\nstate machine keyed by\n(step, toolCallId) / (step, textId)"]
  E["source tool events\n(on_tool_start / on_tool_end)"] --> X["deriveExpectations\n(one lifecycle per step+toolCallId)"]
  P --> R["reconstructLifecycles\n(what the stream delivered)"]
  X --> D["completeness differ\n(expected vs delivered)"]
  R --> D
  V --> OUT["report: violations,\nstats, exit code"]
  D --> OUT
```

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

## Features

- **11 ordering and lifecycle invariants** (INV-01..INV-11) enforced by a state machine keyed by `(step, toolCallId)` and `(step, textId)`, plus **3 completeness codes** (COMP-01..COMP-03) from the source-event diff.
- **Two oracles, separately exposed**: validity (`checkStream`) runs standalone; completeness (`checkCompleteness` with `--source`) catches well-formed-but-incomplete streams that no ordering rule can detect.
- **Corpus of 5 real, closed upstream bugs** ([#18831](https://github.com/vercel/ai/issues/18831), [#21146](https://github.com/vercel/ai/issues/21146), [#21548](https://github.com/vercel/ai/issues/21548), [#22806](https://github.com/vercel/ai/issues/22806), [#11415](https://github.com/vercel/ai/issues/11415)), each with buggy/fixed fixture pairs and a provenance manifest; 17 corpus-matrix tests assert the expected code fires on buggy and not on fixed.
- **Never fail-fast parsing**: `parseJsonlStream` collects every offending line; malformed JSON and protocol-unknown types are reported per line, exit code 2.
- **No runtime SDK dependency**: the chunk discriminator set is a structural snapshot against `ai@6.0.348` types; the validator cannot conflict with the SDK version you embed.
- **299 tests** across 16 files (4,701 `expect()` calls), including property-based tests (fast-check) and adversarial input suites; release gate enforces lint, types, tests, coverage floors, corpus matrix, bench artifacts, and repo hygiene.
- **Throughput**: `checkStream` medians span ~1.14M to ~1.51M chunks/s across workload sizes on one machine (non-monotonic in stream size; the medium workload is the fastest); `parseJsonlStream` ~152 MB/s median. See [Benchmarks](#benchmarks).

## CLI reference

```text
stream-invariants [options] [command]
stream-invariants check [options] <streamFile>
```

- `<streamFile>` — JSONL stream file (one chunk per line), or `-` to read stdin (e.g. `cat stream.jsonl | bun src/cli/index.ts check -`).
- `--source <eventsFile>` — source tool events: JSONL of `on_tool_start` / `on_tool_end` objects, or a JSON array file. Enables completeness checking.
- `--format text|json` — text report (default) or machine-readable JSON on stdout.
- `--strict` — report unknown chunk types as violations (INV-11).
- `-V, --version`, `-h, --help`.

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | valid stream (and complete, when `--source` is given) |
| 1 | violations found (report on stdout) |
| 2 | usage error, unreadable file, or malformed input (every offending line is reported) |

<details>
<summary>Full <code>stream-invariants check --help</code> output</summary>

```text
Usage: stream-invariants check [options] <streamFile>

Check a recorded Vercel AI SDK UI message stream (JSONL, one UIMessageChunk per
line) against the protocol's ordering and lifecycle invariants: tool output
before tool input, tool chunks with no start, steps closed while parts are open,
chunks after error, and toolCallIds re-emitted across steps (vercel/ai #18831,
#21548, #11415). With --source, also diff the tool lifecycles the stream
actually delivered against the tool events the agent emitted, catching
well-formed streams that silently dropped tool calls (vercel/ai #21146, #22806).

Arguments:
  streamFile             JSONL stream file (one chunk per line), or "-" to read
                         stdin

Options:
  --source <eventsFile>  source tool-events file (JSONL of
                         on_tool_start/on_tool_end objects, or a JSON array
                         file); enables completeness checking
  --format <format>      output format: text or json (default: "text")
  --strict               report unknown chunk types as violations (INV-11)
  -h, --help             display help for command

Exit codes:
  0  valid stream (and complete, when --source is given)
  1  violations found (report on stdout)
  2  usage error, unreadable file, or malformed input (every offending line is reported)
```

</details>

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

Full public API (`src/index.ts`):

| Export | Kind | Purpose |
| --- | --- | --- |
| `checkStream(chunks, opts?)` | function | Validity oracle; ordering and lifecycle invariants |
| `checkCompleteness(chunks, expectations)` | function | Completeness oracle; expected vs delivered lifecycles |
| `deriveExpectations(events)` | function | Pair `on_tool_start`/`on_tool_end` into per-`(step, toolCallId)` expectations |
| `parseJsonlStream(text)` | function | JSONL input adapter; collects every offending line |
| `isAiSdkChunk` / `coerceAiSdkChunks` | function | Structural guard / coercion against the chunk discriminator set |
| `isKnownChunkType` | function | Discriminator-set membership test |
| `mockStream` / `mockSourceEvents` | function | Deterministic fixture generators (seeded) |
| `INVARIANTS`, `getInvariant` | function | Registry of the 14 invariant/completeness definitions |
| `toMatchStreamInvariants` | function | Vitest matcher (see below) |
| `UiMessageChunk`, `SourceToolEvent`, `ToolLifecycleExpectation`, `InvariantDefinition`, `CheckOptions`, `CheckReport`, `Result`, `StreamStats`, `Violation`, `JsonlParseError`, `MockStreamOptions`, `MatcherResult` | types | Shared result and input types |

## Vitest matcher

The matcher is delivered without importing Vitest, so consumers on Vitest can extend `expect` while this repo keeps testing with `bun:test`:

```ts
import { streamInvariantsVitestExtend } from 'ai-sdk-stream-invariants/src/matcher/vitest';

expect.extend(streamInvariantsVitestExtend);
expect(recordedChunks).toMatchStreamInvariants();
```

The matcher structural-guards each chunk (the same guard `parseJsonlStream` applies), then runs the validity oracle. Completeness needs its own source-events input and is intentionally not folded in.

## Comparison with existing approaches

- **The SDK's own test utility** ([`ai/test`](https://ai-sdk.dev/docs/ai-sdk/test)) mocks the provider spec — `doGenerate` / `doStream` — so you can drive your agent against a canned model. It does not record, replay, or validate the emitted UI message stream protocol; it tests your agent against a mock, not the stream your adapter produced.
- **The SDK's Stream Protocols documentation** ([ai-sdk.dev](https://ai-sdk.dev/docs/reference/stream-protocol)) catalogs every chunk type, and `readUIMessageStream` is the SDK's consumer/reducer for the stream. Neither formally specifies cross-chunk ordering invariants, and a reducer is built to consume what it is given, not to flag what is missing.
- **Generic schema validators** (zod, ajv) check chunk shape, not cross-chunk state; INV-01..INV-10 are statements about sequences of chunks, not about any single object.
- **AG-UI [`verifyEvents`](https://github.com/ag-ui-protocol/ag-ui)** is the closest analog: a state-machine validator, but for the AG-UI protocol, not the AI SDK UI message stream. It has documented strictness issues ([CopilotKit #2684](https://github.com/CopilotKit/CopilotKit/issues/2684): valid interleaved streams rejected) and no completeness check — truncated streams can resolve as success ([ag-ui #2300](https://github.com/ag-ui-protocol/ag-ui/issues/2300)).
- **No offline validator for the AI SDK UI message stream was found on npm in the searches performed (Dec 2026)**; the registry surface is producers, consumers, and adapters. This is a hedged absence claim, not an absolute one.

## Testing strategy

- **Unit suites** for every `src/` module: state machine, evaluator, definitions, differ, expectations, adapters, chunk model (299 tests, 4,701 `expect()` calls across 16 files, `bun test` in ~0.7 s).
- **Corpus matrix** (`test/integration/corpus-matrix.test.ts`): 17 tests asserting each buggy fixture fires its expected code and each fixed fixture does not.
- **Property-based tests** (`test/adversarial/property.test.ts`, fast-check 5.0.0): generated streams must never crash the checker; valid streams must validate.
- **Adversarial suites** (`test/adversarial/failure-modes.test.ts`): malformed JSONL, unknown chunk types, unserializable payloads (circular references, BigInt), a 10 MB single line.
- **CLI integration**: the commander wiring is tested through `runCheck` without spawning processes (`test/integration/check-command.test.ts`, `test/integration/cli.test.ts`).
- **Release gate** (`bun run gate`, 9 checks): biome clean, `tsc --noEmit`, test floor (280), coverage floor (≥ 85% lines + functions on all `src/` modules; bun 1.3.14 emits no branch metric — a manual branch audit is documented in the test suites), corpus matrix, bench artifacts, and repo hygiene.
- **CI** (`.github/workflows/ci.yml`): the same lint/typecheck/test/gate on `ubuntu-latest` and `macos-latest`, plus a bench smoke test asserting artifacts exist.

## Benchmarks

Seed 20261216, bun 1.3.14, Intel Xeon, `ai` 6.0.348, Linux; medians over 30 timed runs per workload (5 for CLI cold start). Methodology, p95 values, and caveats: [BENCHMARKS.md](BENCHMARKS.md).

| Workload | Chunks | Median | Throughput (median) | Throughput (p95) |
| --- | --- | --- | --- | --- |
| `checkStream` small | 106 | 0.09 ms | ~1.14M chunks/s | ~1.55M chunks/s |
| `checkStream` medium | 990 | 0.65 ms | ~1.51M chunks/s | ~1.80M chunks/s |
| `checkStream` large | 9,999 | 7.51 ms | ~1.33M chunks/s | ~1.48M chunks/s |
| `checkCompleteness` (9,999 chunks, 769 expectations) | 9,999 | 1.8 ms | — | — |
| `parseJsonlStream` | 9,999 | 4.36 ms | ~152 MB/s | ~163 MB/s |
| CLI cold start (28-chunk fixture) | 28 | 35.1 ms | — | — |

These are single-machine numbers for orientation, not a benchmark of the AI SDK itself. The throughput curves are not monotonic in stream size; small-stream numbers include fixed per-call overhead. Do not extrapolate beyond the measured sizes.

## Corpus

`test/corpus/` holds one directory per upstream issue with `buggy.jsonl`, `fixed.jsonl` (and `source-events.jsonl` where the failure needs source events) plus a `manifest.json` recording provenance and expected codes. Every fixture is a minimal reproduction transcribed by hand from the public issue report — they are not captured production streams.

| Issue | Bug shape | fixedIn | Expected code |
| --- | --- | --- | --- |
| [#18831](https://github.com/vercel/ai/issues/18831) | reused `toolCallId` suppresses the second `tool-input-start` | `@ai-sdk/langchain` 3.0.67 | INV-02 |
| [#21146](https://github.com/vercel/ai/issues/21146) | values-only streams drop tool lifecycle chunks | 3.0.107 | COMP-01 (needs `--source`) |
| [#21548](https://github.com/vercel/ai/issues/21548) | tool output before tool input | 3.0.119 | INV-01 |
| [#22806](https://github.com/vercel/ai/issues/22806) | direct model streams drop tool chunks | closed without a fix | COMP-01 (needs `--source`) |
| [#11415](https://github.com/vercel/ai/issues/11415) | ancestor lifecycle replayed in a later step | unknown (Jan 2026, 2.0.x era; honestly labeled in the manifest) | INV-05 |

**Authorship caveat.** These are upstream bugs in `@ai-sdk/langchain`, fixed upstream by the Vercel AI SDK maintainers and contributors — the [#18831](https://github.com/vercel/ai/issues/18831) fix landed via PR [vercel/ai#18837](https://github.com/vercel/ai/pull/18837), authored by `ai-sdk-factory[bot]`. For the record: issues [#21146](https://github.com/vercel/ai/issues/21146) and [#21548](https://github.com/vercel/ai/issues/21548) were reported by this repository's author (`mahan-fk`); [#18831](https://github.com/vercel/ai/issues/18831) was reported by `mdnanocom`. This repository only reproduces the bugs as fixtures; it makes no authorship claim about any upstream fix, and it does not patch the SDK — it validates streams.

## What this does not do

- It does not patch, wrap, or intercept the Vercel AI SDK. It validates a recorded stream, offline.
- It does not test your client-side reducer, your UI, or your transport (SSE framing, HTTP status codes, retries). If your UI mishandles a valid stream, this tool cannot see it.
- It does not verify the stream against a live model or re-run your agent; completeness ground truth comes from the source events you supply.
- It does not track new AI SDK releases automatically; the chunk snapshot follows `ai@6.0.348` (see limitations).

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

## Contributing

Run the full gate before opening a PR; it must pass all nine checks:

```bash
bun install
bun run gate
```

Corpus additions follow the derived-fixture provenance policy: a new fixture directory needs `buggy.jsonl`, `fixed.jsonl`, a `manifest.json` with a `provenance` field, and a corpus-matrix entry asserting the expected code. Invariant additions update `src/core/invariants/definitions.ts`, the state machine, and the tests in `test/unit/`. Design rationale lives in [DECISIONS.md](DECISIONS.md); known failure history in [FAILURES.md](FAILURES.md).

## License

[MIT](LICENSE) — see the LICENSE file. Copyright (c) 2026 Mahan.

## References

- Upstream issues reproduced in the corpus: [vercel/ai#18831](https://github.com/vercel/ai/issues/18831), [#21146](https://github.com/vercel/ai/issues/21146), [#21548](https://github.com/vercel/ai/issues/21548), [#22806](https://github.com/vercel/ai/issues/22806), [#11415](https://github.com/vercel/ai/issues/11415); fix PRs [#18837](https://github.com/vercel/ai/pull/18837), [#11417](https://github.com/vercel/ai/pull/11417).
- Vercel AI SDK stream protocol documentation: [ai-sdk.dev/docs/reference/stream-protocol](https://ai-sdk.dev/docs/reference/stream-protocol); test utility: [ai-sdk.dev/docs/ai-sdk/test](https://ai-sdk.dev/docs/ai-sdk/test).
- AG-UI protocol and its `verifyEvents` validator: [github.com/ag-ui-protocol/ag-ui](https://github.com/ag-ui-protocol/ag-ui); strictness and completeness gaps: [CopilotKit #2684](https://github.com/CopilotKit/CopilotKit/issues/2684), [ag-ui #2300](https://github.com/ag-ui-protocol/ag-ui/issues/2300).
- In-repo docs: [docs/architecture.md](docs/architecture.md), [DECISIONS.md](DECISIONS.md), [LIMITATIONS.md](LIMITATIONS.md), [FAILURES.md](FAILURES.md), [BENCHMARKS.md](BENCHMARKS.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md).
