# Changelog

All notable changes to `wash-session` (`/wash`) are documented here.

This project is pre-release; everything below is grouped under a single
unreleased entry. The format is loosely based on
[Keep a Changelog](https://keepachangelog.com/).

## [Unreleased] — 0.1.0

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
- Never-overwrite guarantee: `/wash` always writes a new clone and validates it
  (byte-hashing the source before and after) to prove the original was
  untouched; it fails closed and writes an error report if it cannot clone
  safely.
- Schema-drift safety: records a schema fingerprint and **aborts on unknown
  record types in the modified region** (exit `3`); unknown types in the
  preserved prefix are tolerated and copied verbatim.
- CLI (`wash-session`): mode/boundary flags (`--mode`, `--turn`,
  `--conservative`, `--aggressive`), semantic hints (`--hint` and positional
  alias, `--since`, `--before`, `--after`, `--keep`, `--avoid`), I/O and flow
  (`--input`, `--output-dir`, `--dry-run`, `--review`), analyzer selection
  (`--heuristics-only` / `--no-model`), and meta flags (`--token-cap`,
  `--resume-smoke-test`, `--help`, `--version`). Deferred flags parse as
  non-error no-ops.
- Exit codes: `0` success/dry-run/help, `2` validation failed, `3` abort,
  `4` usage error.

### Post-build improvements

- **Model backend made functional.** The headless `claude -p` model backend is
  now the default when `claude` is on `PATH`, with automatic heuristic fallback
  otherwise. The model *classifies* where contamination begins; a deterministic
  detector *decides* the cut.
- **Consequence-aware confidence calibration.** Confidence is now a function of
  the cut's consequence — removal fraction (dominant), corroboration, margin,
  and hint agreement — not just the loudest signal. Cuts removing >60% of records
  force a review prompt (unless `--aggressive`); high confidence is unreachable
  above a one-third removal without strong corroboration and margin; alternatives
  are always recorded.
- **Self-consistency.** The model path draws K independent samples (default 3,
  new `--samples <N>` / `--consistency <N>`, cap 5; `N=1` disables the ensemble),
  clusters their onsets into a consensus, and uses their agreement as confidence.
  Scattered samples (agreement below 0.5) force review and record the dissenting
  clusters as alternatives, surfacing run-to-run model variance instead of hiding
  it.
- **Clean-session detection ("nothing to wash").** Two deterministic, overridable
  gates: a cheap heuristic pre-gate that short-circuits before any model call when
  there is no contamination signal, and a post-analysis gate that no-ops when the
  detected boundary would remove less than 5% of records. Both write nothing and
  exit `0`. New `--force` flag bypasses both gates (as do `--turn N` and any
  hint).
- **Clone provenance marker.** Every clone carries a `wash-provenance` sidecar
  record so re-running `/wash` with auto-discovery excludes only actual clones —
  a session that merely discusses or once ran `/wash` is no longer wrongly
  dropped from discovery. The marker is a non-message META record, so it never
  enters the conversation chain or the resume leaf. Exit `3` now also covers
  "no clone possible."
- **Heuristic latest-safe onset placement.** The heuristic backend's onset
  selection was recalibrated toward the latest safe boundary (preferring
  sustained-degradation clusters over the first blip) to reduce its early-boundary
  over-removal bias. It remains a limited fallback; the model path is primary.
- **Secret redaction hardening.** Secret/credential patterns are redacted from
  the synthetic replacement tail and the manifest before anything is written.
