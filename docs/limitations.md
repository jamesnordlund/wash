# Limitations

Known limitations and behavioral caveats for `/wash` (`wash-session`). Read this
before relying on the tool in a critical workflow.

## Vendor-internal session schema may change

The Claude Code session format is **vendor-internal** and may change between
harness versions. `/wash` mitigates this in two ways:

- It records a **schema fingerprint** (CLI version + observed record types) in
  the manifest.
- It **aborts on unknown records in the modified region.** If any record between
  the cut boundary and the `/wash` invocation has a type `/wash` does not
  recognize, the tool writes nothing and exits with code `3`
  (`unknown-record-in-modified-region`). Unknown record types that appear only
  in the *preserved prefix* are tolerated and copied verbatim.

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

`/wash` operates on the *conversation transcript* only. It never touches your
working tree, and it never runs git mutations. If the abandoned path left
changes on disk, the replacement tail includes a reconciliation clause naming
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

The model backend is invoked read-only and out-of-process; invalid model output
degrades safely (one repair retry per sample, then heuristic fallback if every
sample is invalid).

## The heuristic backend is a limited fallback

The heuristic backend is a crude, deterministic fallback — it is **not** the
primary path. Its signal *detection* is early-biased and sparse: it tends to
anchor contamination onset at the **first** correction or tool-error, which is
usually normal iteration rather than the start of sustained contamination.
Empirically (across ~37 real sessions) this makes it
place the boundary far too early — removing 80–99% of nearly every real
session — while short/no-signal sessions correctly hit the "nothing to wash"
pre-gate.

The consequence-aware confidence calibration contains this: those huge
heuristic cuts are capped at `medium` confidence and **forced to review** rather
than silently applied. But the underlying limitation stands — on sessions where
the heuristic cannot localize mid-session contamination, it will either report
clean or over-remove. **The model path is primary and handles these cases**; use
`--heuristics-only` only when you need offline/deterministic runs and accept the
coarser boundary.

## Model non-determinism is managed, not eliminated

The model backend is inherently non-deterministic. `/wash` **manages** this with
self-consistency (K independent samples clustered into a consensus, agreement
used as confidence) — it does not eliminate it. The effect is that a genuinely
ambiguous session surfaces as **low agreement plus a forced review prompt**,
rather than a stable single answer that happens to be one lucky draw. When you
need a finer agreement gradient on a hard session, raise the sample count with
`--samples 5` (`--samples 1` disables the ensemble and restores single-call,
higher-variance behavior).

## The resume smoke test is gated (off by default)

The end-to-end resume smoke test (which actually resumes the clone and checks it
responds) is **disabled by default** because of its token cost. Enable it with
`--resume-smoke-test`. Without it, `/wash` still validates the clone
structurally (prefix preserved, tail present, ordering, chain integrity,
original unmodified, no forbidden framing) before presenting a resume command.

## Known limitation: backup and manifest paths are resolved relative to the working directory

The clone **backup** and the **manifest** are written under
`<cwd>/.claude/washes/` — relative to the current working directory, not the
source project directory. (The working directory is now injected as a dependency,
which makes tests hermetic, but it still defaults to `process.cwd()`, so this
behavior is unchanged for normal invocations.) **Run the helper from the
repository root** so the relative default output directory (`.claude/washes/`)
lands correctly. If you invoke `wash-session` from a subdirectory, the backup and
manifest may be written to an unexpected location. Passing an absolute
`--output-dir` pins the manifest location regardless of the working directory
(the backup path always follows the working directory).
