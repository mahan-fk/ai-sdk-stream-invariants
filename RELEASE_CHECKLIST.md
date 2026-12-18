# RELEASE_CHECKLIST.md — ai-sdk-stream-invariants

Pre-publication checklist. Items marked AUTHOR need a decision only the repository owner can make. Everything else is mechanical.

## 1. Pre-publish repository state (verified 2026-12-18)

- [x] `bun test`: 299 pass / 0 fail / 4,701 expect() calls, 16 files
- [x] `bun run gate`: 9/9 checks, `GATE PASSED — all checks green.`
- [x] Git: 19 commits, tag `v0.1.0`, working tree will be committed before the archive is cut
- [x] LICENSE: MIT, `Copyright (c) 2026 Mahan` — AUTHOR: confirm the holder line is what you want public
- [x] package.json: `license: MIT`, bin `stream-invariants`, single runtime dep `commander@15.1.0`
- [x] SECURITY.md, CHANGELOG.md, DECISIONS.md, LIMITATIONS.md, FAILURES.md, BENCHMARKS.md, docs/architecture.md present
- [ ] AUTHOR: confirm the GitHub username, then decide whether the README authorship caveat should also disclose which corpus issues (if any) you reported yourself (#21146, #21548 were filed by `mahan-fk`; #18831 by `mdnanocom`). Current framing makes no personal claim — safe either way.

## 2. Repository description and topics (paste-ready)

Description (147 chars):

```
Validity and completeness checker for Vercel AI SDK UI message streams: 11 invariants + a completeness oracle, on a corpus of 5 real upstream bugs.
```

Topics (10):

```
vercel-ai-sdk  ai-sdk  streaming  stream-validation  llm-agents  typescript  developer-tools  testing  vitest  ci
```

## 3. Placeholders to replace after the repo URL exists

```bash
grep -rn "GITHUB_REPOSITORY_URL" README.md LINKEDIN_POST.md   # replace all with the real URL
```

Also replace `<owner>` in the badge URLs below. Nothing else in the README contains placeholders.

## 4. After first push

- [ ] Push, then watch the first CI run (`.github/workflows/ci.yml`, ubuntu + macos matrix, Bun 1.3.14).
- [ ] After the first green run, add the CI badge as the only status badge, on line 5 of the README (before the status paragraph):

```markdown
[![CI](https://github.com/<owner>/ai-sdk-stream-invariants/actions/workflows/ci.yml/badge.svg)](https://github.com/<owner>/ai-sdk-stream-invariants/actions/workflows/ci.yml)
```

- [ ] Verify the workflow filename is `ci.yml` in the repo's Actions URL before pasting (a wrong filename renders a broken badge).
- [ ] Optional npm publish (AUTHOR decision; the README currently says "not yet published" — if you publish, also update the status line and add the npm badge `https://img.shields.io/npm/v/ai-sdk-stream-invariants`).

## 5. Release v0.1.0

The tag already exists locally and must ship in the pushed history. GitHub release:

- Title: `v0.1.0 — two-oracle stream checker`
- Notes draft (paste-ready, adjust the date):

```
First tagged release.

- Validity oracle: 11 ordering/lifecycle invariants (INV-01..INV-11) enforced by a state machine keyed by (step, toolCallId).
- Completeness oracle: COMP-01..03 diff emitted tool lifecycles against the agent's source events; catches well-formed-but-incomplete streams (#21146, #22806 shapes).
- Corpus: 5 real, closed upstream issues as buggy/fixed fixture pairs with provenance manifests.
- CLI (`stream-invariants check`), TypeScript library, dependency-free Vitest matcher.
- 299 tests, release gate (9 checks) green, benchmarks committed.
```

## 6. Security and hygiene

- [x] SECURITY.md present (trust model: offline validator, untrusted input is data)
- [ ] Run `git log -p | grep -iE "api[_-]?key|secret|token" | head` once before pushing (expected: no hits)
- [x] .gitignore excludes node_modules; no local paths in committed files
- [x] GitHub Actions permissions: workflow uses default contents/read-only; no secrets required (verified in ci.yml)

## 7. Manual verification (fresh clone)

```bash
git clone <repo> && cd ai-sdk-stream-invariants
bun install
bun test                     # expect: 299 pass, 0 fail
bun run gate                 # expect: GATE PASSED
bun src/cli/index.ts check test/corpus/18831/buggy.jsonl   # expect: 2 INV-02 violations, exit 1
```

Then open the README on github.com and check: the Mermaid diagram renders, the `<details>` block collapses, the invariant table aligns, and every relative link (DECISIONS.md, BENCHMARKS.md, ...) resolves.

## 8. LinkedIn launch

This repository is post #1 in the campaign order (see the campaign PUBLICATION_PLAN). The final post is `LINKEDIN_POST.md` in this repo; replace its `[GITHUB_REPOSITORY_URL]`, do one human editorial pass, and link the release (not the tree) if you want the tag visible.
