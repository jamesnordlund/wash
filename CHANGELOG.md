# Changelog

All notable changes to `wash-session` are documented here.

This project is experimental pre-alpha software. The format is loosely based on
[Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

**Breaking candidate: 0.3.1** (root and Pi). This replaces the unreleased 0.2.0 previews. [Build from a trusted checkout](README.md#build-first) before using any host.

### Changed

- Pick a completed answer, review the retained and omitted history excerpts and your full correction, then confirm once. Wash rechecks the source before asking the host to fork. It doesn't roll back files or Git. The agent can act under native permissions.
- `/wash` now accepts stable Pi `>=1.10.0 <2.0.0` and can keep answers after compaction or context edits. It checks the context Pi will restore and sends only in the verified replacement session.
- Claude Code 2.1.358: Wash can offer an earlier completed answer before an unsupported or unfinished tail. It forks with Agent SDK 0.3.358 and launches interactive Claude. Sessions interrupted during tool use remain unsupported.
- Wash accepts only stable Codex `>=0.179.0 <0.180.0` because goal deferral is experimental. The server's user agent must start with a `wash/<version>` token. Wash rejects a second one. Completed answers after failed or interrupted turns can qualify. Wash blocks an initial `!`. It defers goal continuation at fork creation, clears the copied goal only on the verified fork and checks that it's gone before clean shutdown. Wash then opens the fork with `codex --no-daemon resume`, using a local in-process server. Attachments may survive.
- Both interactive CLIs receive the correction in process arguments and can act immediately under native permissions, including automatic approvals. [What was verified](docs/compatibility.md).
- [Inspect native history without resuming](docs/limitations.md#after-a-stop-or-interruption) if anything is uncertain. Don't resend. Even on cancellation a Codex fork may retain a goal that redirects work.

### Removed

- Claude preview skill and installer, restricted Pi bundle, Codex manual-handoff plugin, private recovery readers and writers, manifests and Wash audits. Disable old installations separately. No migration or cleanup runs; disabling Wash leaves native forks intact.
- Automatic suggestions from the user workflow. The offline fixture regressions remain separate; the held-out gate is still `blocked-no-held-out-evidence`.

## [0.1.2] — 2026-08-09

### Added

- A relocatable Claude Code skill bundle with an allowlisted runtime, manifest
  schema, build metadata, SHA-256 inventory, safe personal/project installer,
  and installed-layout smoke test.
- Validated project-root inference, an explicit `--project-root` override, a
  durable manifest v0.3 JSON Schema, strict TypeScript and lint/format gates,
  and a standalone fixture-evaluation workstream with versioned labels and
  explicitly provisional beta criteria.
- Pinned CI and CodeQL workflows, Dependabot configuration, contribution and
  support policies, issue/PR templates, and a repository-hardening workflow.

### Changed

- Node.js 22 is now the minimum supported runtime, and CI covers Node.js 22 and
  Node.js 24 on Linux, macOS, and Windows.
- Repository, backup, manifest, and ignore-hygiene operations now share one
  canonical project root, including from Git subdirectory invocations.
- Numeric flags require complete safe positive integers, and the helper version
  is read from package metadata rather than duplicated in source.

### Removed

- npm publication/linking and the legacy `.claude/commands/wash.md` installation
  model. `/wash` is now distributed only as `.claude/skills/wash`.

## [0.1.1] — 2026-08-09

### Safety and compatibility hardening

- The model classifier now runs in an empty temporary directory with Claude safe
  mode, no tools, strict/empty MCP configuration, slash commands and Chrome
  disabled, no session persistence, a restricted environment, and JSON Schema
  output validation.
- Long transcripts now receive a bounded all-window coarse pass followed by a
  localized full-fidelity refinement, so late-session records cannot be starved
  by an early character cap.
- Self-consistency now accounts separately for requested, valid, onset, clean,
  and invalid samples; all-requested agreement drives confidence, and onset
  clustering uses logical turns. Every decision now requires review; reviewers
  can select a legal alternative and keep, edit, or drop generated claims.
- Every typed hint is passed to the model and deterministically constrains the
  legal boundary after semantic matching.
- Clone and manifest construction uses private staging, independent validation,
  a final append-aware source recheck, per-file atomic renames, an integrity-bound
  readiness marker, and cleanup/retraction on tested failure boundaries.
- Temporary snapshots are always disposed. Backups are delayed until validation,
  retracted with failed clones, and sensitive artifacts use owner-only modes.
- The session body no longer contains `wash-provenance`, synthetic vendor/model
  identifiers, an invented assistant acknowledgment, or an invented
  `last-prompt`. A native-shaped corrective user record is the resume leaf;
  provenance, adapter identity, impact diagnostics, and SHA-256 bindings live in
  manifest v0.3. Active facts, failed paths, and canonical directions carry
  source record indices and hashes; unsupported analyzer claims are omitted.
- Wash validates native session-record shapes and byte-rewrite compatibility
  using a structural fingerprint; the recorded
  Claude Code version is diagnostic, not a compatibility gate. The real
  create/wash/resume canary passed locally with Claude Code 2.1.220 on
  2026-08-09.
- Validation now rejects malformed JSONL, unknown candidate record types,
  duplicate UUIDs, unreachable/incorrect leaves, wrong session ids, malformed
  tool interactions, removed-record hashes, and manifest hash mismatches.
- `--resume-smoke-test` now runs a real tool-free, non-persistent Claude loader
  against a distinct disposable clone, bound to the returned session id and
  exact corrective user message. The reviewed target remains private until it
  passes.
- Cut severity and the clean-session post-gate now use logical-turn, user-turn,
  and estimated-token impact rather than raw record percentage. Free/keep hints
  no longer bypass clean-session detection.
- A typed `WashPlan`, property-style mutation matrix, versioned evaluation
  schema/reducer, and compatibility matrix were added.
- `wash-session install` and `wash-session doctor` were added; advertised
  no-op flags were removed. CI, package metadata/allowlisting, tarball checks,
  and `SECURITY.md` were added.

### Initial `/wash` implementation

- Prefix-preserving session surgery: automatically detect the likely
  contamination boundary, clone the session, preserve the valid prefix exactly,
  and replace the contaminated suffix with a synthetic first-person corrective
  user message. The original session is never modified.
- First-person replacement tail: removed-suffix lessons are rewritten as
  user-owned constraints (verified facts, negative constraints, open questions,
  recommended next action); prior-agent-failure framing is confined to the audit
  manifest and blocked from the active session by a forbidden-phrase lint.
- Audit manifest (JSON + Markdown) under `.claude/washes/` recording what was
  removed, why, and how it was replaced, plus repo state and a schema
  fingerprint. Audit only — never injected into the resumed context.
- Never-overwrite guarantee: `/wash` always writes a new clone, validates source
  integrity, and fails closed with an error report if it cannot clone safely.
- Schema-drift safety: records a schema fingerprint and **aborts on unknown
  record types in the modified region** (exit `3`); unknown types in the
  preserved prefix are tolerated and copied verbatim.
- CLI (`wash-session`): mode/boundary flags (`--mode`, `--turn`,
  `--conservative`, `--aggressive`), semantic hints (`--hint` and positional
  alias, `--since`, `--before`, `--after`, `--keep`, `--avoid`), I/O and flow
  (`--input`, `--output-dir`, `--dry-run`, `--review`), analyzer selection
  (`--heuristics-only` / `--no-model`), and meta flags (`--token-cap`,
  `--resume-smoke-test`, `--help`, `--version`).
- Exit codes: `0` success/dry-run/help, `2` validation failed, `3` abort,
  `4` usage error.

### Post-build improvements

- **Model backend made functional.** The headless `claude -p` model backend is
  now the default when `claude` is on `PATH`, with automatic heuristic fallback
  otherwise. The model _classifies_ where contamination begins; a deterministic
  detector _decides_ the cut.
- **Consequence-aware confidence calibration.** Confidence is now a function of
  the cut's consequence — logical-turn, user-turn, and estimated-token impact,
  plus corroboration, margin, and hint agreement — not just the loudest signal.
  Alternatives are always recorded and every result is reviewed before writing.
- **Self-consistency.** The model path draws K independent samples (default 3,
  new `--samples <N>` / `--consistency <N>`, cap 5; `N=1` disables the ensemble),
  clusters their onsets into a consensus, and uses their agreement as confidence.
  Scattered samples (agreement below 0.5) force review and record the dissenting
  clusters as alternatives, surfacing run-to-run model variance instead of hiding
  it.
- **Clean-session detection ("nothing to wash").** Two deterministic, overridable
  gates: a cheap heuristic pre-gate that short-circuits before any model call when
  there is no contamination signal, and a post-analysis gate that no-ops when the
  detected boundary would remove less than 5% of conversational impact. Both
  write nothing and exit `0`. `--force`, `--turn N`, and binding cut/onset hints
  bypass both gates; free context and `--keep` do not assert contamination.
- **Clone lineage.** Auto-discovery excludes published clone ids recorded in
  external manifests, while sessions that merely discuss or once ran `/wash`
  remain eligible. Exit `3` also covers "no clone possible."
- **Heuristic latest-safe onset placement.** The heuristic backend's onset
  selection was recalibrated toward the latest safe boundary (preferring
  sustained-degradation clusters over the first blip) to reduce its early-boundary
  over-removal bias. It remains a limited fallback; the model path is primary.
- **Secret redaction hardening.** Secret/credential patterns are redacted from
  the synthetic replacement tail and the manifest before anything is written.
