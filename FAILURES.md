# Failures

Real failures hit while building this checker, and what each taught. Ordered roughly by when they were found. Nothing here is hypothetical; every entry cost a red run or a debugging session.

## Corpus matrix initially red: INV-05 false-positived the 18831 fixed variant

The first corpus-matrix run flagged `test/corpus/18831/fixed.jsonl` with four INV-05 violations. The id-only ancestor-replay rule treated the step-2 reuse of `call_1` as a resurrection, but that fixture is the *correct* post-fix behavior: a provider `toolCallId` legitimately reused across steps with fresh arguments. Lesson: a `toolCallId` is not a lifecycle identity — `(step, toolCallId)` plus input identity is. INV-05 was reworked to compare the `toolName` + `input` signature at `tool-input-available` against the signature recorded when the earlier lifecycle closed (see [DECISIONS.md](DECISIONS.md), [docs/architecture.md](docs/architecture.md)), and the matrix went green.

## Circular payload crashed `JSON.stringify` in `inputSignatureOf`

The input-signature computation assumed every `input` serializes. A circular payload threw inside `JSON.stringify` and took the validator down with it — the tool crashed on the very kind of hostile input it exists to survive. The fix wraps the signature in a `try/catch`: unserializable inputs have no signature, never match, and replay detection for that call is skipped rather than crashed. The behavior is documented as a limitation ([LIMITATIONS.md](LIMITATIONS.md) #6) instead of papered over.

## Chunks after `finish` were silently accepted

The first state machine only checked lifecycle state per chunk; anything arriving after the terminal `finish` chunk simply fell through the switch and was ignored. A truncated-then-resumed stream would pass. The `finishSeen` guard was added so every non-`finish` chunk after `finish` raises INV-06 (`error` already had this via INV-07). Lesson: terminal states need explicit rejection, not implicit fall-through.

## commander 15's `helpDisplayed` code made `--help` exit 2

Commander throws a `CommanderError` for `--help`, and its code is `commander.helpDisplayed`, not `commander.help` (the code the first exit-code mapping expected). Every `--help` invocation therefore landed in the generic error branch and exited 2 — broken for interactive use and for `man`-style tooling. The mapping now checks `helpDisplayed` and `version` explicitly and returns 0 for both; everything else that commander throws is a usage error (exit 2). Lesson: read the library's actual error codes; do not guess adjacent names.

## U+FEFF is ECMAScript whitespace, so `.trim()` tolerates BOMs

A byte-order mark at the start of a JSONL file survives into the first line, and `JSON.parse` rejects it — but the blank-line skipper uses `.trim()`, and ECMAScript's `WhiteSpace` production includes U+FEFF. So `"\uFEFF"` as a whole line is skipped as blank, and a BOM-prefixed JSON object line would fail to parse. The surprising behavior (a BOM-only line treated as blank) is preserved deliberately and documented here rather than "fixed" — matching ECMAScript semantics is more defensible than inventing a stricter rule. If a BOM precedes actual JSON on a line, `JSON.parse` still reports it as invalid JSON and the line is a parse error.

## `Bun.spawn` ignores the `input` option

The CLI integration tests pipe stdin with `-`. The natural approach — `Bun.spawn` with an `input` option — silently produced no stdin data at all: the child read EOF and the test failed. Bun's spawn does not honor `input`; the fix is to write to `child.stdin` (`proc.stdin.write(...); proc.stdin.end()`) after spawning. Lesson: verify platform API behavior empirically; the type checker accepted the ignored option without complaint.

## `chart.ts` template-literal quote bug, caught pre-release

`bench/chart.ts` builds its SVG through template literals, and an early version emitted attribute values with the wrong quote character, producing malformed SVG (e.g. unquoted or wrongly-quoted attributes that renderers rejected). It was caught by inspecting the generated file before release, not by a test. Lesson for a chart with no test harness: read the artifact, do not trust the string assembly.

## Arrays produced the wrong parse error

`typeof [] === 'object'`, so an array element in the JSONL stream fell past the `typeof value !== 'object'` check into the discriminator branch, where `describeJsonKind` never reached its `array` case — a dead branch in both adapters (`src/adapters/jsonl.ts`, `src/adapters/ai-sdk.ts`) and a misleading error message ("unknown or malformed type undefined" instead of "expected a JSON object, got array"). The fix adds an explicit `Array.isArray` rejection ahead of the discriminator check in both files. The corpus matrix's "expected code" assertions are what made the wrong wording visible.

## `bun test` exits 1 with zero test files

Bun's test runner treats "no test files found" as failure (exit 1), not as a no-op. Before any real suites existed, `bun test` could not be green — which is why the scaffold placeholder (`test/scaffold.test.ts`, one passing assertion) existed. The placeholder is scheduled for removal now that real suites cover the tree (see [DECISIONS.md](DECISIONS.md)).
