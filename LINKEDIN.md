# LinkedIn post kit — ai-sdk-stream-invariants

Prepared 2026-12-16. Sources of truth: `/home/z/my-project/audit/linkedin.md` (LinkedIn guidance audit), `/home/z/my-project/audit/stats-standards.md` (stats verification), `bench/results/results.json` (measured benchmarks), `test/corpus/*/manifest.json` (fixture facts). Every stat in this file is either verified in those audits or measured in this repo; see the fact bank in Section 7.

---

## 1. Hook options (first line)

The first line must land inside the ~140-character mobile "see more" fold (~210 is the desktop figure) — audit/linkedin.md, Claim 8. All three candidates clear it.

- **A (leading):** "Five real stream bugs in one adapter. I turned them into invariants." (68 chars — concrete number, active verb, no adjective doing the work.)
- **B:** "No error, no warning — just a tool call your user saw and the stream never announced." (86 chars — names the failure mode before the solution.)
- **C:** "Stack Overflow 2025: 66% of devs are frustrated by almost-right AI output. Streaming has it worse." (99 chars — leads with the data point; risk: reads more like a newsletter opener.)

Use A. It survives the fold on mobile, and the specificity ("five", "invariants") does the work a marketing adjective would otherwise fake.

## 2. The post (ready to paste)

> Five real stream bugs in one adapter. I turned them into invariants.
>
> Stack Overflow's 2025 survey puts a number on the pain: 66% of developers are frustrated by AI output that's almost right but not quite. Here's the streaming version of that, and it's nastier than a wrong answer.
>
> A UI message stream can be well-formed and still wrong: the model runs a tool, your component renders the result, and the stream never announced the tool call. No malformed chunk, no error. The message is quietly incomplete, and no schema check will ever catch it.
>
> So I took five real closed bugs in the @ai-sdk/langchain adapter — a reused toolCallId suppressing the second tool-input-start, values-only streams dropping whole tool lifecycles, tool output emitted before tool input, direct model streams dropping tool_call_chunks, ancestor calls replayed as orphans — and turned them into an executable contract. Two oracles: a state machine that checks 11 stream invariants, plus a completeness diff of the emitted stream against the source events, because two of the five bugs are schema-valid and only the diff sees them.
>
> The corpus is the contract. Each fixture is a real closed issue, shipped as a buggy/fixed pair: the buggy variant must fail with the exact expected violation code, the fixed variant must pass clean. 5 for 5. Cost: 7.5 ms to validate a 10,000-chunk stream.
>
> Code and fixture corpus here: [REPO_URL]
>
> What's the worst silent stream bug you've shipped? I'm collecting war stories.

**Placement notes (do not paste these):**

- Replace `[REPO_URL]` with the repo URL before posting. The link goes in the body, exactly once, wrapped in the "Code and fixture corpus here" sentence. Do not move it to the comments: the first-comment link trick is now itself flagged (reported reach losses far worse), while a body link costs ~16% of reach per the 1.3M-post dataset (eased from 18.8% earlier in 2026; LinkedIn officially confirms nothing). The context sentence is what keeps it from reading as a bare link dump.
- Length: 243 words / 1,489 characters — inside the audited working band (1,200-1,500 core, up to ~2,000 for a full story).
- Hashtags: none by default. The hard cap is 3; for a dev audience even one is probably a tax. If the owner insists on one, `#VercelAISDK` is the only candidate that adds searchability.
- Optional second stat, if a comment thread wants the evals angle (verified, safe to use): LangChain State of Agent Engineering, Feb 2026, n=1,340 — 89% of teams have observability, only 52.4% run offline evals. Fits the "nobody is checking the stream" thread.
- Do not edit the post after publishing (see Section 4).

## 3. Visual spec — the fixture x variant matrix

One image, posted with the text (text + one chart is the audited workhorse format for technical posts; image ~3.2% average engagement vs ~2.0% text-only). It is also the save-bait: a reference table engineers will bookmark.

**Chart:** a 5-row x 2-column matrix. Rows = the five issues. Columns = "buggy variant" and "fixed variant". Each cell is fully colored with a short label in white.

**Exact data (rebuildable in any tool — matplotlib, Excel, Figma):**

| Row | Issue (label: id + one-line bug) | Buggy variant cell | Fixed variant cell |
|---|---|---|---|
| 1 | `vercel/ai#18831` — reused toolCallId across LangGraph steps; second tool-input-start suppressed | red, label `INV-02` | green, label `clean` |
| 2 | `vercel/ai#21146` — values-only streams (nostream tag) drop tool lifecycles for completed calls | red, label `COMP-01` | green, label `clean` |
| 3 | `vercel/ai#21548` — tool-output-available emitted before tool-input-start | red, label `INV-01` | green, label `clean` |
| 4 | `vercel/ai#22806` — direct model streams drop tool_call_chunks during UI conversion | red, label `COMP-01` | green, label `clean`* |
| 5 | `vercel/ai#11415` — ancestor tool calls re-emitted as orphans in multi-turn | red, label `INV-05` | green, label `clean` |

**Encoding rules:**

- Red = the expected violation code fired; green = the fixed variant validates clean. Colors: a restrained red (~#C0392B) and green (~#1E8449); no gradients. Codes in monospace, `clean` in regular weight.
- The two `COMP-01` rows carry a small corner tag "needs source events" — those two bugs are schema-valid on their own; only the completeness diff (stream vs source events) catches them. This is the visual argument for the two-oracle design, so make the tag legible at thumbnail size.
- `*` footnote on the row-4 fixed cell: "#22806 was closed without a fix; the fixed variant is a normative reconstruction of the behavior the issue asked for." Keep the asterisk — it is the difference between a corpus and a demo.
- Caption under the chart: **"The corpus contract: each fixture is a real closed issue. The buggy variant must fail with exactly the expected code; the fixed variant must pass clean. 5/5."**
- Sizing: square-ish (1200x1200 px) so it survives the feed crop; issue ids at readable size on mobile.

## 4. Timing + engagement plan (per audit/linkedin.md)

1. **Publish only when you can stay at the keyboard for 90 minutes.** "Golden hour is dead" is contradicted by the audit: late-2026 sources agree the first 60-90 minutes still strongly influence distribution, even though posts are now also evaluated over longer windows (strong posts circulate 2+ weeks). Choose presence over day-of-week optimization; the audit verifies the window, not a day.
2. **Pin the Section 6 comment within 1-2 minutes of posting.** Early readers get the INV-05 detail immediately, and the first comment gives them something substantive to react to.
3. **Reply to every comment in the first 60-90 minutes.** Buffer's 72,000-post analysis: replies within the first hour generate 30% more engagement across the post's lifecycle. Make replies substantive (a follow-up detail, a question back) — an insider writeup pegs a thoughtful comment at roughly 15x a like, and the Nov 2026 crackdown demotes generic AI-generated comments hardest.
4. **No edits inside the first hour.** Treat the hour as read-only. The audit has no measured edit-penalty data, so this is discipline rather than verified mechanics — but editing mid-window resets the only thing the ranker is measuring. If there is a factual error, fix it after hour one and disclose the change in a comment.
5. **Leave the link in the body.** Do not "helpfully" repost it in the comments, and do not add a second link; one body link, wrapped in context, is the cheapest verified option.
6. **Play for saves, not applause.** Saves are now the strongest signal and under 3% of posts earn them. The matrix image is the save-worthy artifact; the closing question is the comment engine.
7. **Before posting, align the profile.** The 2026 ranker cross-references post topic against headline and About; make sure the headline names the lane (stream/tooling/evals) before this goes out.
8. **Do not chase dwell second-counts.** The "61 seconds = 15.6% engagement" pairing is a traced myth (single dead agency blog, no dataset). The post earns dwell structurally — concrete numbers, a progression from pain to mechanism to measurement, a question at the end — which is the only version of dwell targeting that survives the audit.

## 5. What NOT to say

- **No upstream-fix authorship claims.** The #18831 fix PR (vercel/ai#18837) was authored by `ai-sdk-factory[bot]`. The author did report issues #21146 and #21548 (disclosed in the README caveat, 2026-12-19), but a reported issue is not a fix: the line is "the fix landed in @ai-sdk/langchain 3.0.67" — never "my fix," "I fixed this upstream," or "a bug I fixed." The framing that survives fact-check: five real upstream bugs turned into an executable contract.
- **No unverified stats.** Forbidden, in any thread or comment: the 45% distrust figure (correct is 46% distrust vs 33% trust — SO 2025); CoderPad's 66/82/54; LangChain's 57.3%-in-production / 32%-quality-blocker pair; the 61s/15.6% dwell pairing; and anything stats-standards.md marks UNVERIFIED or NOT CHECKED (e.g., Octoverse "8x commits" / "TypeScript #1 two years running", Greenhouse n=4,136 / 74%, LF n=234, LangChain 87% run evals / 12% confident / 31% production data / 70% LLM judges, BoundaryML 0.46, CLEAR 1.5-5x, the EMNLP multilingual item). Verified and safe if needed: SO 2025 66% almost-right; SO 2025 46% vs 33%; LangChain Feb 2026 n=1,340 89% observability / 52.4% offline evals; Octoverse 2026 >40% of PRs agent-drafted by September.
- **No benchmark claims about the AI SDK itself.** The 7.5 ms and ~1.1-1.5M chunks/sec numbers measure this validator (Bun 1.3.14, ai@6.0.348, 30 runs, medians) — not the SDK's streaming performance. Never phrase them as "the AI SDK streams at...".
- **No "first ever" / "only" claims.** Not the first stream validator, not the only completeness checker, not the first executable contract. "Five real closed bugs, two oracles, 5/5 corpus" is the whole claim, and it happens to be checkable.
- **Do not imply upstream fixed #22806.** It was closed 2026-10-13 with no fix PR and no fix release; the fixed variant is a normative reconstruction (the chart footnote carries this). If asked, say exactly that.
- **Fact-check before re-adding "three of the five are schema-valid."** The corpus manifests record two (`buggyAloneValid: true` only for #21146 and #22806). The post says "two of the five"; keep it that way unless the manifests change. (Flagged to the owner on 2026-12-16: the asset blurb says three; the manifests say two.)
- **Banned adjectives:** seamless, robust, comprehensive, powerful, game-changer, unlock. No emoji. Hashtags: 0 by default, 3 absolute max.

## 6. Pinned first comment (author posts this as the first comment, immediately after publishing)

> The trickiest call was INV-05: a toolCallId replayed in a later step only counts as a resurrected ancestor when the (toolName, input) pair on tool-input-available is identical to the closed call's. Id-only detection would false-positive on #18831 — there the provider legitimately reuses a toolCallId across LangGraph steps with new arguments, and that stream is correct.

## 7. Fact bank (every number used above, with its source)

| Fact | Source | Status |
|---|---|---|
| 66% of developers frustrated by "almost right but not quite" AI output | Stack Overflow 2025 Developer Survey (survey.stackoverflow.co/2025/ai) | VERIFIED, stats-standards.md row 6 |
| 46% distrust vs 33% trust AI accuracy (use 46, never 45) | Stack Overflow 2025 | VERIFIED (correction), stats-standards.md row 6b |
| 89% observability; 52.4% offline evals; n=1,340 (Feb 2026) | LangChain State of Agent Engineering | VERIFIED, stats-standards.md row 1 |
| >40% of PRs agent-drafted by Sept 2026 | GitHub Octoverse 2026 | VERIFIED, stats-standards.md row 4 |
| 7.5 ms to validate a 9,999-chunk stream (median; p95 8.6 ms) | bench/results/results.json, checkStream.large | Measured, this repo (Bun 1.3.14, ai 6.0.348, 30 runs) |
| ~1.1-1.5M chunks/sec validation throughput | results.json checkStream medians: 1,143,239 / 1,514,822 / 1,326,084 chunks/sec | Measured, this repo |
| Five issues and their expected codes: #18831→INV-02, #21146→COMP-01, #21548→INV-01, #22806→COMP-01, #11415→INV-05; fixed variants clean | test/corpus/*/manifest.json (buggyExpects / fixedExpects) | Measured, this repo |
| #22806 closed without fix; fixed variant is a normative reconstruction | test/corpus/22806/manifest.json (upstreamFix: none-closed-without-fix) | Measured, this repo |
| #18831 fixed in @ai-sdk/langchain 3.0.67; fix PR #18837 bot-authored (ai-sdk-factory[bot]) | test/corpus/18831/manifest.json; owner's authorship caveat | Measured + owner instruction |
| 11 invariants, INV-01..INV-11 | src/core/invariants/definitions.ts | Measured, this repo |
| INV-05 replay detection compares the (toolName, input) signature on tool-input-available, not the id alone | src/core/invariants/state-machine.ts (isAncestorReplay / inputSignatureOf) | Measured, this repo |
| Two of five corpus bugs are well-formed-but-incomplete (21146, 22806) | manifests: buggyAloneValid = true for those two only | Measured, this repo |
| Body link costs ~16% of reach (eased from 18.8%); comment-link trick now flagged; LinkedIn confirms nothing officially | audit/linkedin.md, Claim 4 (van der Blom 1.3M-post dataset) | VERIFIED per audit |
| First 60-90 minutes still strongly influence distribution; posts also evaluated/resurface over 2+ weeks | audit/linkedin.md, Claim 1 / Claim 10 | VERIFIED per audit |
| Replying to comments in the first hour: +30% engagement across lifecycle | audit/linkedin.md, Claim 10 (Buffer, 72,000 posts) | VERIFIED per audit |
| Comments ~15x likes; saves strongest signal, <3% of posts earn them | audit/linkedin.md, Claim 9 | VERIFIED per audit |
| Mobile fold ~140 chars, desktop ~210; recommended post length 1,200-1,500 (to ~2,000) | audit/linkedin.md, Claim 8 | VERIFIED per audit |
| Engagement by format: documents ~6.6%, image ~3.2%, text ~2.0%; carousel reach fell ~40% | audit/linkedin.md, Claim 3 / Claim 11 | VERIFIED per audit |
| 61s dwell = 15.6% engagement pairing is a myth | audit/linkedin.md, Claim 7 | VERIFIED as myth |
