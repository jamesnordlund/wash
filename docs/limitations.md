# Claude Code limitations

Known limitations for the Claude Code `/wash` skill and helper. For Pi's native
extension and the optional Codex handoff, see the [multi-harness guide](multi-harness.md).

## Vendor-internal session schema may change

The Claude Code session format is **vendor-internal** and may change between
harness versions. `/wash` mitigates this in two ways:

- It records a **schema fingerprint** (CLI version + observed record types) in
  the manifest.
- It first **aborts on unknown records in the modified region**, then requires
  the `claude-jsonl` adapter to recognize the complete source fingerprint before
  any candidate is staged. Unknown types in either the removed suffix or the
  preserved prefix therefore fail closed with exit code `3`.
- The session adapter validates identity/version/parent fields plus message and
  leaf shapes, and requires byte-rewrite-compatible identity fields.
  The version value must be internally consistent and syntactically valid, but
  is not allowlisted. Structurally compatible versions without a canary are
  reported as untested. Versioned sanitized fixtures and status live under
  `tests/fixtures/compatibility/`.

If a future harness version changes the schema, expect `/wash` to fail closed
rather than produce a corrupt clone.

## Auto-compaction in the prefix may encode contaminated reasoning

If the session was **auto-compacted** before washing, the preserved prefix may
contain a summary record that already encodes contaminated reasoning. `/wash`
cannot un-bake that summary. When a compaction index postdates the detected
contamination onset, `/wash` sets a **compaction flag** so you can see it (it is
surfaced in `--review` output and the manifest). Consider shifting the boundary
or reviewing the compacted summary before resuming.

## `/wash` cleans the conversation, not the repository

`/wash` operates on the _conversation transcript_ only. It never changes project
source files or git history. Its one repository-hygiene mutation is adding the
private artifact directories to `.gitignore` before staging;
the skill installer does not modify the target project's ignore file. If the abandoned path left changes on disk, the replacement tail includes a reconciliation clause naming
the affected files and telling you to revert or reconcile them — but you must do
that yourself before resuming.

## The model backend is optional

Boundary detection can use either a model backend or a deterministic heuristic
backend:

- **Default:** the headless `claude -p` model backend is used when `claude` is
  found on your `PATH`.
- **Fallback:** if `claude` is not on `PATH`, `/wash` uses the heuristic backend
  automatically.
- **Forced offline / deterministic:** pass `--heuristics-only` (or its alias
  `--no-model`) to force the heuristic backend regardless of `PATH`. This makes
  runs deterministic and offline-safe.

The model backend is invoked out-of-process in an empty temporary working
directory with `--safe-mode`, an empty tool set, strict/empty MCP configuration,
slash commands disabled, Chrome disabled, no session persistence, one maximum
turn, and a JSON Schema. Authentication/provider variables are retained, but ambient Claude/Node
customization variables are not. Transcript snippets and typed hints are
secret-redacted before prompt construction. This prevents transcript prompt injection from
turning the classifier into a tool-using agent. Invalid model output degrades
safely (one repair retry per sample, then heuristic fallback with zero-agreement
diagnostics if every sample is invalid).

## The heuristic backend is a limited fallback

The heuristic backend is a crude, deterministic fallback — it is **not** the
primary path. Its signal _detection_ is early-biased and sparse: it tends to
anchor contamination onset at the **first** correction or tool-error, which is
usually normal iteration rather than the start of sustained contamination.
Empirically (across ~37 real sessions) this makes it
place the boundary far too early — removing 80–99% of nearly every real
session — while short/no-signal sessions correctly hit the "nothing to wash"
pre-gate.

The consequence-aware confidence calibration contains this: those huge
heuristic cuts are capped at `medium`. Every wash currently requires review,
regardless of confidence. But the underlying limitation stands — on sessions where
the heuristic cannot localize mid-session contamination, it will either report
clean or over-remove. **The model path is primary and handles these cases**; use
`--heuristics-only` only when you need offline/deterministic runs and accept the
coarser boundary.

## Model non-determinism is managed, not eliminated

The model backend is inherently non-deterministic. `/wash` **manages** this with
self-consistency (K independent samples clustered by logical turn into a
consensus, agreement used as confidence) — it does not eliminate it. Invalid
and clean samples reduce all-requested agreement rather than disappearing. The
effect is that a genuinely
ambiguous session surfaces as **low agreement plus a forced review prompt**,
rather than a stable single answer that happens to be one lucky draw. When you
need a finer agreement gradient on a hard session, raise the sample count with
`--samples 5` (`--samples 1` disables the ensemble and restores single-call,
higher-variance behavior).

## Review is mandatory while calibration matures

Confidence is diagnostic only at this stage. Every wash requires approval,
including `high` results. The terminal review can select a surfaced legal
boundary and keep, drop, or edit each evidence-linked active claim. An edited
claim becomes reviewer-owned and loses transcript-evidence attribution. The
review shows the exact selected record boundary and sanitized replacement text
before asking for approval. End-of-input at any review prompt aborts publication.
If the minimum replacement message exceeds the token cap, Wash aborts with a
`minimum message exceeds token cap` diagnostic showing the estimate and cap.
Free-form `--hint` and `--keep` constrain analysis but do not assert contamination or
bypass the clean-session gates. Explicit `--keep`/`--avoid` values are also
rendered as user-owned constraints and remain editable during review.

## The resume smoke test is explicit (off by default)

The end-to-end resume smoke test actually runs a tool-free, non-persistent
`claude --resume` canary and checks the outer session id plus an exact copy of
the corrective user message immediately preceding the probe. It is **disabled by
default** because it makes a real model call and consumes usage from the
configured account or provider. Enable it with `--resume-smoke-test`. The local
`claude` command must already be authenticated, but an Anthropic API key is not
specifically required. Claude Code can only load a UUID-named session from its
project session directory, so Wash publishes and retracts a distinct disposable
canary clone first. The reviewed target filename remains absent until that
canary passes. Without the canary,
`/wash` still validates JSON syntax, native record types, session identity,
prefix bytes, removed-tail hashes, graph/leaf reachability, ordered one-to-one
tool pairs, manifest hashes, append-only source integrity, and active-context
framing before publication.

## Publication is staged, but the vendor loader remains the final authority

The candidate JSONL and manifest files remain in private staging directories
until independent checks pass. The session JSONL contains only recognized native
records and ends on the corrective user turn; provenance is external. The final
session filename, JSON manifest, and Markdown manifest are each published with a
same-filesystem atomic rename. Those separate renames are not one cross-directory
atomic transaction. Wash-owned lineage trusts only an integrity-bound `.ready`
marker renamed after both manifest files exist. The optional loader canary is
briefly visible under a disposable UUID in the vendor session directory; it and
its temporary backup are retracted before the reviewed target is published.

Temporary source snapshots are removed on every pipeline exit. Backups are not
published until candidate validation passes, and clone retraction also retracts
the corresponding backup. Sensitive files request owner-only POSIX modes where
supported. Windows does not represent effective access with these POSIX mode
bits; files and directories inherit Windows ACLs, so the project and Claude
session directories must be restricted to the current account. This substantially
narrows failure exposure, but it does not turn the private Claude Code schema
into a supported public API. Use `/wash doctor` and, for higher assurance,
`--resume-smoke-test` after Claude Code upgrades.

## Calibration evidence is still growing

The checked-in evaluation corpus and reducer define logical-turn onset ranges,
clean false positives/negatives, separate early/late error, asymmetric loss,
unsupported-claim rate, reviewer change rate, resume success, cost, and latency.
The checked-in fixtures are regression labels, not a held-out real-session
accuracy claim. Beta readiness still requires a private held-out corpus and real
resume results across every supported Claude Code version.

## Project-root inference is validated but not infallible

Backups, manifests, repository state, and ignore hygiene share one resolved project root. Wash uses this precedence: explicit `--project-root`, a transcript cwd whose encoded Claude session directory matches the selected source, the invocation's Git top-level, then the canonical invocation directory for non-Git or synthetic inputs. Subdirectory invocations therefore normally collapse to the repository root.

For an explicitly selected transcript that was moved between machines or projects, its recorded cwd may be unavailable or may fail validation. In that case Wash falls back to the invocation project and logs the source of the decision. Pass `--project-root <dir>` whenever that fallback would own the wrong repository. A relative `--output-dir` is resolved under the selected project root; outside paths are refused because ignore hygiene cannot be established there.

Auto-discovery reads clone lineage only from integrity-bound `.ready` markers in the default `<project-root>/.claude/washes/` manifest directory. When using a custom output directory, select a prior clone explicitly with `--input` if needed.
