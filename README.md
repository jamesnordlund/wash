# wash-session (`/wash`)

Prefix-preserving Claude Code session surgery.

`/wash` automatically finds the likely point where a coding-agent session went
off-track, clones the session, preserves the valid prefix exactly, replaces the
contaminated suffix with a synthetic **first-person corrective user message**,
writes an audit manifest, and returns a new session you can resume.

The original session is never modified.

---

## What it does

- **Finds the off-track point.** Detects the likely contamination boundary
  automatically — no turn counting.
- **Clones the session.** Creates a new whitewashed session; the original is
  left byte-for-byte unchanged.
- **Preserves the prefix exactly.** Records before the boundary are copied
  verbatim (only the session id is rewritten so the clone is internally
  consistent).
- **Replaces the tail.** The contaminated suffix is dropped and replaced with a
  concise first-person corrective user message: verified facts, negative
  constraints, open questions, and a recommended next action.
- **Writes an audit manifest.** A JSON + Markdown record of what was removed,
  why, and how it was replaced (for audit only — not injected into the resumed
  context).
- **Gives you a resume command.** Prints the command/path to resume into the
  whitewashed clone (e.g. `claude --resume <new-session-id>`).
- **Knows when there's nothing to wash.** If the session shows no contamination
  signal (a cheap heuristic pre-gate) or the detected boundary would remove only
  a trivial trailing slice, `/wash` reports "nothing to wash," writes nothing,
  and exits `0`. Override with `--force`, `--turn N`, or a hint.
- **Won't re-wash its own output.** Every clone carries a `wash-provenance`
  marker, so re-running `/wash` with auto-discovery skips clones it already
  produced (and only clones — a session that merely discusses or once ran
  `/wash` stays a valid target).

The best one-line description:

> `/wash` finds where the session went off-track, clones it, keeps the good
> prefix, rewrites the bad tail as first-person constraints, and hands you a
> resumable clean session.

---

## Install / build / run

Requires **Node 20+** (tested on Node 22) and **npm**.

```bash
npm install
npm run build
node dist/cli/bin.js --help
```

The build emits the CLI to `dist/cli/bin.js`. The package also declares a
`wash-session` bin, so once linked on your `PATH` you can call `wash-session`
directly:

```bash
wash-session --mode auto
```

Run the helper **from the repository root** so the clone backup and manifest
land under `.claude/washes/` (see [Limitations](docs/limitations.md) — the
backup path is currently resolved relative to the current working directory).

Other scripts:

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run
```

### Use `/wash` across your projects

The steps above make `/wash` available only while you are working **inside this
repo**. To use it in **any** project:

1. **Put the CLI on your `PATH`** (from this repo):

   ```bash
   npm install && npm run build && npm link   # exposes `wash-session` globally
   ```

   (`npm unlink -g wash-session` to undo.)

2. **Install the slash command at user scope** so Claude Code offers `/wash`
   everywhere, not just in this repo:

   ```bash
   mkdir -p ~/.claude/commands
   cp .claude/commands/wash.md ~/.claude/commands/wash.md
   ```

3. Now, working in **any** project, run `/wash` (or `wash-session --mode auto`
   directly). `--input auto` resolves that project's current session, and the
   backup + manifest are written under that project's `.claude/washes/` — which
   `/wash` adds to that project's `.gitignore` automatically.

Run the helper from the root of the project whose session you want to wash: the
working directory determines which session is discovered and where outputs land.

---

## Usage

`/wash` is normally driven through the Claude Code slash command
(`.claude/commands/wash.md`), which maps your arguments onto the `wash-session`
helper. You can also run the helper directly.

```bash
# Auto-detect the boundary and produce a whitewashed clone
node dist/cli/bin.js --mode auto

# Analyze and show the plan without writing anything
node dist/cli/bin.js --dry-run

# Show the boundary + alternatives + proposed tail, and confirm before writing
node dist/cli/bin.js --review

# Draw more model samples for a genuinely ambiguous session (finer agreement)
node dist/cli/bin.js --samples 5

# Wash anyway, even if the session looks clean
node dist/cli/bin.js --force
```

### Default behavior

Bare `/wash` (`--mode auto`) automatically detects the likely contamination
boundary. **You do not need to count turns.**

### Nothing to wash

If the session isn't contaminated, `/wash` says so and does nothing:

- **No contamination signal.** A cheap deterministic heuristic pre-gate runs
  first; if it finds no signal, `/wash` short-circuits **before** any model call
  (the K model samples are skipped), writes nothing, and exits `0`.
- **Trivial cut.** If the detected boundary would remove **less than 5%** of the
  session (only a trailing exchange), `/wash` treats the session as clean, writes
  nothing, and exits `0`.

Both gates are deterministic, so a "clean" verdict never flips run-to-run. To
wash anyway, assert that contamination exists with `--force`, an explicit
`--turn N`, or any hint — any of these bypasses both gates.

### Hints

You can steer boundary detection with a plain-language hint. A bare positional
argument is an alias for `--hint`:

```bash
/wash "the API surface discussion is where things went wrong"
node dist/cli/bin.js --hint "the API surface discussion went wrong"
```

Hints are semantic (non-exact) — they bias detection, they do not pin an exact
record.

### Modes

| Mode     | When to use |
| -------- | ----------- |
| `open`   | The bad path is unresolved — steer away from it and re-investigate a new route. |
| `closed` | The correct path is known but the transcript is polluted — keep the canonical direction (only when evidence-backed) and rule out the dead ends. |
| `auto`   | Infer open vs. closed from transcript evidence (tests passed / user confirmed / verified final implementation → closed; otherwise open). This is the default. |

---

## Why it works this way

### Why the replacement tail uses first-person user constraints

The resumed agent should not be anchored on prior failure. Instead of narrating
"a previous agent failed," `/wash` converts the lessons from the removed suffix
into **user-owned constraints** — e.g. "I have already ruled out this path,"
"I know that X does not hold." Prior-agent-failure framing belongs only in the
audit manifest, never in the active whitewashed session. The replacement tail is
validated against a forbidden-phrase list before the clone is exposed.

### Why the prefix is preserved

The early session often contains valid requirements and context. `/wash`
preserves the prefix **exactly** by default and only replaces the contaminated
suffix — it does not distill or rewrite the good part unless you ask.

### Why the original session is never overwritten

The original session is evidence. `/wash` always creates a new whitewashed
clone and validates it (byte-hashing the source before and after) to prove the
original was untouched. If it cannot clone safely, it aborts and writes an error
report rather than exposing an unusable session.

### The manifest

Each wash writes a JSON + Markdown manifest under `.claude/washes/` recording
what was removed, why, and how it was replaced, plus repo state and a schema
fingerprint. The manifest is for **audit only** — it is not injected into the
resumed context.

---

## Analyzer: model backend + self-consistency

By default the analyzer uses the **headless `claude -p` model backend** when
`claude` is found on your `PATH`. If `claude` is not on `PATH` (or you pass
`--heuristics-only` / `--no-model`), it falls back to a deterministic heuristic
backend.

The model classifies **where contamination begins**; a deterministic detector
decides the actual cut. To surface run-to-run model variance instead of hiding
it, the model path draws **K independent samples** (default 3, `--samples <N>`,
capped at 5), clusters their proposed onsets into a **consensus**, and uses their
**agreement** as confidence:

- Samples that agree → a strong consensus that can reach `high` confidence.
- Scattered samples (no majority — agreement below 0.5) → the boundary is
  genuinely ambiguous, so confidence is capped and **review is forced**. The
  dissenting clusters are recorded as alternatives in the manifest.

This means a genuinely ambiguous session surfaces as low agreement plus a forced
review prompt, rather than one lucky draw presented as authoritative.
`--samples 5` gives a finer agreement gradient for hard cases; `--samples 1`
disables the ensemble (legacy single-call behavior). The heuristic path ignores
this flag.

### Confidence calibration

Confidence is a function of the *consequence* of the cut, not just the loudest
signal. The calibration layer weighs:

- **removalFraction** — how much of the session the cut removes (the dominant
  term),
- **corroboration** — how many distinct signal types point at the same region,
- **margin** — how clearly the chosen boundary leads the runner-up, and
- **hint agreement** — whether the boundary lands near a user hint.

Large cuts (removing **>60%** of records) always **force a review prompt** and
cannot be silently applied — unless you explicitly pass `--aggressive`. A cut
removing more than a third of the session cannot reach `high` confidence without
strong corroboration and margin. Alternatives are **always** recorded in the
manifest, so the safety valve can never be disabled by an overconfident large
cut.

---

## How `/wash` differs from `/rewind`

- **`/rewind`** restores a prior state — it rolls the session back to an earlier
  checkpoint.
- **`/wash`** does *not* restore a prior state. It clones the session, keeps the
  valid prefix, and **replaces the contaminated suffix with distilled
  first-person constraints**, so the agent resumes forward from a clean, deliberately
  reframed position instead of re-entering the bad path verbatim.

Native `claude --resume --fork-session` copies the tail verbatim and cannot host
a synthetic corrective tail, which is why `/wash` writes its own clone.

---

## CLI reference

```
wash-session [subcommand] [flags]
```

### Mode & boundary

| Flag | Description |
| ---- | ----------- |
| `--mode <open\|closed\|auto>` | Resolved mode (default: `auto`). |
| `--turn <N>` | Advanced fallback: map a logical turn number to a record boundary. Prefer automatic detection. |
| `--conservative` | Preserve more (larger prefix, smaller removed suffix). |
| `--aggressive` | Preserve less (smaller prefix, larger removed suffix). |

### Hints (semantic, non-exact)

| Flag | Description |
| ---- | ----------- |
| `--hint "<text>"` | Free-text hint for where the session went wrong. A bare positional argument is an alias. |
| `--since "<text>"` | Contamination started at/after this described point. |
| `--before "<text>"` | Cut before this described point. |
| `--after "<text>"` | Cut after this described point. |
| `--keep "<text>"` | Content to keep. |
| `--avoid "<text>"` | Content to avoid. |

### I/O & flow

| Flag | Description |
| ---- | ----------- |
| `--input <auto\|path>` | Source selection (default: `auto`). |
| `--output-dir <dir>` | Manifest output directory (default: `.claude/washes`). |
| `--dry-run` | Analyze and show the plan; write nothing. |
| `--review` | Show boundary + alternatives + proposed tail; confirm before writing. |
| `--force` | Wash even if the session looks clean (bypasses both clean-session gates). |

### Analyzer

| Flag | Description |
| ---- | ----------- |
| `--heuristics-only` | Force the deterministic heuristic backend. |
| `--no-model` | Alias for `--heuristics-only`. |
| `--samples <N>` | Model-path self-consistency samples (default `3`, cap `5`; `N=1` disables the ensemble). |
| `--consistency <N>` | Alias for `--samples`. |

By default the analyzer uses the headless `claude -p` model backend when
`claude` is on your `PATH`, and falls back to the heuristic backend otherwise.
The `--samples`/`--consistency` flag applies only to the model path; the
heuristic path ignores it. See
[Analyzer: model backend + self-consistency](#analyzer-model-backend--self-consistency)
and [Limitations](docs/limitations.md).

### Meta

| Flag | Description |
| ---- | ----------- |
| `--help`, `-h` | Show help and exit `0`. |
| `--version` | Print version and exit `0`. |
| `--token-cap <N>` | Replacement-tail token cap (default: `800`). |
| `--resume-smoke-test` | Gated end-to-end resume smoke test (default: off). |

### Deferred flags

These are parsed and reported as "not yet implemented" (non-error, no-op):
`--rewrite-happy-path`, `--distill-prefix`, `--distill-all`,
`--compress-prefix`, `--preserve-user-turns`, `--provider <name>`.

### Exit codes

| Code | Meaning |
| ---- | ------- |
| `0` | Success / dry-run / help. |
| `2` | Validation failed. |
| `3` | Abort (unknown record in modified region / no clone possible). |
| `4` | Usage error. |

---

## Safety notes

- The original session is evidence — it is never modified.
- The valid prefix is preserved exactly by default (no distillation unless
  requested).
- `/wash` cleans the *conversation*, not the *repository*. If the abandoned path
  left changes on disk, the replacement tail says so; revert or reconcile them
  before resuming.

See [docs/limitations.md](docs/limitations.md) for the full list of known
limitations.
