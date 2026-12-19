# LinkedIn post — ai-sdk-stream-invariants (FINAL)

Angle: a valid stream is not a complete stream. Published as-is (one human editorial pass by the author before posting, per campaign rule).

## Post

I turned five real, closed Vercel AI SDK bugs into JSONL fixtures. 11 invariants plus a completeness oracle catch all five offline.

A valid stream is not a complete stream.

The UI message stream protocol lets a tool call vanish without a single protocol error. The final message renders, nothing throws, and the tool result is just... gone. Five real, closed bugs in the @ai-sdk/langchain adapter behave exactly this way.

I built a standalone checker with two oracles:

- A validity oracle: a state machine keyed by (step, toolCallId) enforcing 11 ordering invariants (tool output before input, deltas with no start, ancestor tool calls resurrected in later steps).
- A completeness oracle: derives the tool lifecycles the agent's source events required, then diffs them against what the stream actually delivered.

Why two? Issues #21146 and #22806 produced streams that pass every ordering rule while silently dropping tool calls. No state machine over the stream alone can detect an absence — you need the agent's own events as ground truth. That gap is the whole reason for the second oracle.

Every fixture is a minimal reproduction hand-transcribed from the public issue reports, not a captured production stream — worth remembering before generalizing from five cases.

Repo: https://github.com/mahan-fk/ai-sdk-stream-invariants

If you build agents on this SDK, clone it, run bun test, then:
bun src/cli/index.ts check test/corpus/18831/buggy.jsonl
and watch INV-02 fire on a stream a reducer would happily consume.

#VercelAISdk #LangGraph

---

## Posting notes (not part of the post)

- Hook rationale: first line is a first-person declaration ("I turned...") with three hard, checkable numbers (five bugs, 11 invariants, all five caught), no question opener, no "you"-addressed phrasing, no engagement bait. First 140 characters carry the whole claim.
- Character count of the post body: 1,551 characters (re-measured by code after the 2026-12-19 reconciliation edits; excludes the heading and these notes; includes the repository URL and hashtags), within the 1,200–2,000 target.
- Hashtags: two narrow ones, written as searchable keywords in the copy too; no generic #AI.
- Banned-phrase check: no "excited/thrilled", no "game changer", "revolutionary", "cutting-edge", "seamless", "next-generation"; no invented anecdotes; the bug count and issue numbers are verifiable in the repo's corpus.
- First-comment fallback (if reach is weak or the link is moved to a comment): the runnable repro — `bun src/cli/index.ts check test/corpus/18831/buggy.jsonl` outputs two INV-02 violations and exits 1, on a stream a reducer accepts; corpus for #21146 with `--source` shows COMP-01 on a stream that passes every ordering rule.
- Reserved fact 1 (for replies asking "doesn't AG-UI already do this?"): AG-UI's verifyEvents is a state-machine validator for a different protocol, with a documented completeness gap — ag-ui #2300: truncated streams resolve as success. That is the exact failure class this completeness oracle targets.
- Reserved fact 2 (for replies asking about generalization): all five corpus bugs sit in one adapter (@ai-sdk/langchain), so the signal is concentrated; the invariants themselves are protocol-level, but the evidence base is one adapter — say so when claiming reach.
- Link placement: repo link in the post body (personal profile, not a company page).
