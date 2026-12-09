# Changelog

All notable changes to `wash-session` (`/wash`) are documented here.

This project is experimental pre-alpha software. The format is loosely based on
[Keep a Changelog](https://keepachangelog.com/).

## [0.2.0] — Unreleased

Root, Claude, and Pi use the coordinated `0.2.0` identity. The Codex manual-handoff plugin remains independently versioned at `0.1.0`.

### Added

- Pi `/wash` for the exact Pi 1.6.0/macOS restricted local offline fullscreen profile: choose an active-branch cut and review the full supported plain-text user and assistant history retained through that cut, together with your own multiline correction. Then explicitly select **Show handoff for manual copy** to display both as plain text for manual copying into a fresh chat. Unsupported or undetectable launches refuse before Wash saved-session source access.
- The Pi artifact now carries `bundle.json` and complete `SHA256SUMS` identity inputs. Native publication remains disabled because Pi may render saved fields before Wash can establish a safe review surface.
- Optional Codex plugin `0.1.0` with `$wash-handoff:wash-handoff` for a user-reviewed draft and manual paste into a fresh chat. The exact Codex 0.172.0 loopback smoke is mechanics-only; the retained grounding rubrics are prospective and not executed.
- Documentation for separately invoking the existing clean-candidate commands, capturing final Claude/Pi manifests and checksums plus a complete Codex file inventory/digests, preserving evidence-category boundaries, and manually aggregating requester-only Gate 5 evidence.

### Changed

- Claude Code 2.1.332 `/wash` now requires the macOS `sdk-cli` saved-record profile for each accepted user/assistant record and its linked Darwin environment. It remains read-only saved-text preview with no approval, publication, native-context readback, generated correction, or resume command.
- Within the supported Claude saved-text profile, preview accepts `high` or `medium` effort and positive safe-integer `max_tokens` without changing cut selection. Other saved request metadata remains restricted to the [documented shapes](docs/claude-code.md#supported-saved-request-metadata). Refusals identify the field or category and record number where applicable without echoing input.
- The Claude skill builder compares full `HEAD` and raw Git status bytes (including all untracked files) before compilation and again before promotion. Failed Git verification or a mismatch prevents promotion; matching dirty snapshots produce development output only.
- Root/lockfile/Pi metadata now agree on `0.2.0`; Pi peer compatibility is exact `1.6.0`. Codex remains independently `0.1.0` and must be candidate-bound through its source inventory and digests.
- Compatibility documentation now defines non-interchangeable evidence categories and keeps missing, stale, unavailable, failed, wrong-SHA, or changed-byte evidence blocked.
- Both previews leave Git status unknown. Pi keeps the advisory separate, renders Wash review text outside program-status metadata, and keeps the draft in memory without an external-editor shortcut.
- Claude skill installation and interrupted-install recovery require local macOS APFS. Claude bundle, install, and verification commands preserve the Pi build; `npm run clean` removes all generated outputs.
- Forced Claude skill upgrades retain installer backups under `.claude/.wash-install/`, outside skill discovery. Historical copies, including `wash.backup-*` under `skills/`, require manual review.

### Removed

- Unsupported named-model and three-check grounding-pass language. The Codex loopback provider returns canned text and establishes no grounding or model-quality result.
- The halted internal, unshipped aggregate release-candidate verifier implementation—including its automated readiness record, hosted client, and computed readiness verdict—was removed. Existing release commands now run individually and produce results; the test engineer records sanitized evidence facts, and humans review them.
- Automatic suggestions and the legacy Claude stdin publication route from the distributed workflow. The held-out suggestion gate remains `blocked-no-held-out-evidence`.
- New project-local Wash artifacts, redundant persistent source backups, and `.gitignore` edits. Historical artifacts, fixtures, and previously installed skill copies are not migrated or trusted as current evidence.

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
