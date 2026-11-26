# wash-session (`/wash`)

Prefix-preserving session surgery for Claude Code, with a Pi 1.6.0 integration under release review.

> [!WARNING]
> **Experimental pre-alpha software for author-operated testing.** This project
> edits copies of Claude Code's private session format, which can change without
> notice. Review every proposed boundary and replacement constraint, keep the
> original session, and begin with disposable or low-value sessions. Structural
> compatibility is checked at runtime; the real resume canary has currently been
> exercised on Claude Code 2.1.220.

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
  concise first-person corrective user message. Every generated fact, ruled-out
  path, and canonical direction carries source record indices and hashes;
  unsupported analyzer strings are omitted.
- **Writes an audit manifest.** A JSON + Markdown record of what was removed,
  why, and how it was replaced (for audit only — not injected into the resumed
  context).
- **Gives you a resume command.** Prints the command/path to resume into the
  whitewashed clone (e.g. `claude --resume <new-session-id>`).
- **Knows when there's nothing to wash.** If the session shows no contamination
  signal (a cheap heuristic pre-gate) or the detected boundary would remove only
  a trivial trailing slice, `/wash` reports "nothing to wash," writes nothing,
  and exits `0`. Override with `--force`, `--turn N`, or an explicit onset/cut
  hint (`--since`, `--before`, `--after`, or `--avoid`).
- **Keeps provenance outside Claude's private format.** Manifest lineage is keyed
  by clone session id, so default auto-discovery skips published clones without
  inserting a custom record into vendor JSONL.

The best one-line description:

> `/wash` finds where the session went off-track, clones it, keeps the good
> prefix, rewrites the bad tail as first-person constraints, and hands you a
> resumable clean session.

---

## Install the Claude Code `/wash` skill

The Claude Code edition is distributed as a skill, not as an npm package. Node **22+** and npm are build prerequisites; CI tests Node 22 and Node 24.

From a trusted checkout:

```bash
npm ci --ignore-scripts
npm run install:skill
```

This builds an allowlisted, checksummed artifact under `build/skill/wash/` and installs it at `~/.claude/skills/wash/`, making `/wash` available across projects. An existing installation is never silently overwritten; review it, then opt in with:

```bash
npm run install:skill -- --force
```

To install only in one project:

```bash
npm run install:skill -- --scope project --project-dir /path/to/project
```

Use `--force` to replace an existing project installation. The previous installation is retained as a timestamped sibling backup.

The bundle contains `SKILL.md`, a relocatable launcher, compiled zero-runtime-dependency JavaScript, license and version metadata, the manifest schema, and `SHA256SUMS`. Verify the exact installed layout without touching personal Claude configuration with:

```bash
npm run smoke:skill
```

For repository development, `npm run build` emits the internal helper at `dist/cli/bin.js`; it is not an npm publication surface. `npm run verify` runs formatting, lint, both TypeScript checks, tests, fixture evaluation, and the bundled-skill smoke test.

---

## Pi and Codex

Pi 1.6.0 has a separate native `/wash` package build for testing from a trusted checkout. See [Pi installation, review, and resume](docs/multi-harness.md). It does not require Claude to analyze a session.

Codex has a [manual handoff skill](docs/multi-harness.md#manual-codex-handoff). It drafts a correction you can review and paste into a fresh chat. Codex clone publication is still unavailable.

## Claude Code usage

`/wash` is driven through the Claude Code skill at `.claude/skills/wash/SKILL.md`, which maps arguments onto its bundled helper. Direct `node dist/cli/bin.js` calls below are development/debugging equivalents, not a separately distributed CLI.

```bash
# Auto-detect the boundary and produce a whitewashed clone
node dist/cli/bin.js --mode auto

# Analyze and show the plan without writing anything
node dist/cli/bin.js --dry-run

# Review is mandatory; this compatibility flag explicitly requests the same UI
node dist/cli/bin.js --review

# Draw more model samples for a genuinely ambiguous session (finer agreement)
node dist/cli/bin.js --samples 5

# Wash anyway, even if the session looks clean
node dist/cli/bin.js --force
```

### Default behavior

Bare `/wash` (`--mode auto`) automatically detects the likely contamination
boundary. **You do not need to count turns.** Every proposed wash opens a review
flow before publication. The reviewer can choose any surfaced legal boundary,
keep/drop/edit each evidence-linked claim, and see the finalized record boundary
and sanitized replacement text before approving. End-of-input during review
aborts publication. Edited claims are recorded as reviewer-owned.

### Nothing to wash

If the session isn't contaminated, `/wash` says so and does nothing:

- **No contamination signal.** A cheap deterministic heuristic pre-gate runs
  first; if it finds no signal, `/wash` short-circuits **before** any model call
  (the K model samples are skipped), writes nothing, and exits `0`.
- **Trivial cut.** If the detected boundary would remove **less than 5%** of
  conversational impact—the maximum of logical-turn, user-turn, and estimated
  token fractions—`/wash` treats the session as clean, writes nothing, and exits
  `0`. Raw record percentage is retained only as an audit diagnostic.

Both gates are deterministic, so a "clean" verdict never flips run-to-run. To
wash anyway, assert that contamination exists with `--force`, an explicit
`--turn N`, or an explicit onset/cut hint. `--hint` and `--keep` provide context
but do not themselves assert contamination or bypass clean-session detection.

### Hints

You can steer boundary detection with a plain-language hint. A bare positional
argument is an alias for `--hint`:

```bash
/wash "the API surface discussion is where things went wrong"
node dist/cli/bin.js --hint "the API surface discussion went wrong"
```

Hints are semantic (non-exact) — they bias detection, they do not pin an exact
record.

`--keep` and `--avoid` also become explicit user-owned constraints in the
reviewed replacement message. They need no transcript citation because they
come directly from the current user, and they remain editable or removable
during mandatory review.

### Modes

| Mode     | When to use                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `open`   | The bad path is unresolved. Steer away from it and re-investigate a new route.                                           |
| `closed` | Continue with a canonical direction when supported. Without one, the replacement uses neutral wording.                   |
| `auto`   | Default. Use closed wording when a supported canonical direction remains in the replacement. Otherwise use open wording. |

A canonical direction requires a cited, explicit, single-line user confirmation
whose direction exactly matches the proposal after sanitization. Passing tests
alone are insufficient.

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
suffix; required clone identity and preserved-leaf references are reconciled.

### Why the original session is never overwritten

The original session is evidence. `/wash` writes a candidate under a private
staging directory, independently validates it, and only then atomically renames
it to the final session filename. The source may grow by append while analysis
runs, but any non-append mutation aborts publication; source integrity is checked
again immediately before the rename. Temporary snapshots are deleted on every
exit. Backups are created only after candidate validation and are retracted with
a failed clone. Sensitive candidates, backups, manifests, and error reports are
created with owner-only POSIX modes where the platform supports them. Windows
uses inherited ACLs instead of these POSIX mode bits, so keep the project and
Claude session directories restricted to your Windows account.

### The manifest

Each wash writes a JSON + Markdown manifest under `.claude/washes/` recording
what was removed, why, and how it was replaced, plus repo state, analyzer sample
accounting, impact in logical/user turns, adapter identity, a schema fingerprint,
and SHA-256 bindings to the source snapshot and clone. Manifest v0.3 also records
evidence-linked active claims. JSON and Markdown use individual atomic renames;
an integrity-bound `.ready` marker is renamed last and is the atomic commit signal
for Wash lineage. The manifest is for **audit only** — it is not injected into
the resumed context.

---

## Analyzer: model backend + self-consistency

By default the analyzer uses the **headless `claude -p` model backend** when
`claude` is found on your `PATH`. If `claude` is not on `PATH` (or you pass
`--heuristics-only` / `--no-model`), it falls back to a deterministic heuristic
backend.

Claude Code must already be authenticated for the model backend. A local
Claude.ai Pro/Max login or any other provider supported by your Claude Code
installation works; an Anthropic API key is not specifically required.

The subprocess runs in an empty temporary working directory with Claude safe
mode, no tools, no MCP configuration, no slash commands, no Chrome integration,
no session persistence, and JSON-Schema-validated output. Transcript text is
treated as untrusted classifier input, and each subprocess is capped at one
turn.

The model classifies **where contamination begins**; a deterministic detector
decides the actual cut. To surface run-to-run model variance instead of hiding
it, the model path draws **K independent samples** (default 3, `--samples <N>`,
capped at 5), clusters their proposed onsets into a **consensus**, and uses their
**agreement** as confidence:

- Samples that agree → a strong consensus that can reach `high` confidence.
- Scattered samples (no majority — agreement below 0.5) → the boundary is
  genuinely ambiguous, so confidence is capped and **review is forced**. The
  dissenting clusters are recorded as alternatives in the manifest.

Invalid and clean samples remain in the denominator; the manifest records
requested, completed, schema-valid, onset, clean, and invalid sample counts plus
consensus fractions over all requested and valid samples. Onsets cluster in
logical-turn space rather than raw JSONL distance. Long transcripts first expose
bounded summaries of every selected window, including late-session windows, then
run a full-fidelity localized refinement pass.

This means a genuinely ambiguous session surfaces as low agreement plus a forced
review prompt, rather than one lucky draw presented as authoritative.
`--samples 5` gives a finer agreement gradient for hard cases; `--samples 1`
disables the ensemble (legacy single-call behavior). The heuristic path ignores
this flag.

### Confidence calibration

Confidence is a function of the _consequence_ of the cut, not just the loudest
signal. The calibration layer weighs:

- **conversational removal impact** — the maximum removed fraction across
  logical turns, user turns, and estimated tokens (the dominant term),
- **corroboration** — how many distinct signal types point at the same region,
- **margin** — how clearly the chosen boundary leads the runner-up, and
- **hint agreement** — whether the boundary lands near a user hint.

Large cuts (removing **>60%** of conversational impact) are capped and flagged.
`--aggressive` can acknowledge that consequence but cannot bypass mandatory
human approval. Every decision, including `high`, requires review until held-out
calibration supports a narrower automation policy. Alternatives are always
recorded in the manifest.

---

## How `/wash` differs from `/rewind`

- **`/rewind`** restores a prior state — it rolls the session back to an earlier
  checkpoint.
- **`/wash`** does _not_ restore a prior state. It clones the session, keeps the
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

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--mode <open\|closed\|auto>` | Resolved mode (default: `auto`).                                                               |
| `--turn <N>`                  | Advanced fallback: map a logical turn number to a record boundary. Prefer automatic detection. |
| `--conservative`              | Preserve more (larger prefix, smaller removed suffix).                                         |
| `--aggressive`                | Preserve less (smaller prefix, larger removed suffix).                                         |

### Hints (semantic, non-exact)

| Flag                | Description                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `--hint "<text>"`   | Free-text hint for where the session went wrong. A bare positional argument is an alias. |
| `--since "<text>"`  | Contamination started at/after this described point.                                     |
| `--before "<text>"` | Cut before this described point.                                                         |
| `--after "<text>"`  | Cut after this described point.                                                          |
| `--keep "<text>"`   | Content to keep.                                                                         |
| `--avoid "<text>"`  | Content to avoid.                                                                        |

### I/O & flow

| Flag                   | Description                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `--input <auto\|path>` | Source selection (default: `auto`).                                                                                                   |
| `--project-root <dir>` | Explicit owner for repository state, backups, and Wash manifests. Normally inferred from a validated transcript cwd or Git top-level. |
| `--output-dir <dir>`   | In-project manifest output directory (default: `.claude/washes`); outside paths are rejected.                                         |
| `--dry-run`            | Analyze and show the plan; write nothing.                                                                                             |
| `--review`             | Compatibility flag; boundary/claim review is mandatory for every wash.                                                                |
| `--force`              | Wash even if the session looks clean (bypasses both clean-session gates).                                                             |

### Analyzer

| Flag                | Description                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `--heuristics-only` | Force the deterministic heuristic backend.                                               |
| `--no-model`        | Alias for `--heuristics-only`.                                                           |
| `--samples <N>`     | Model-path self-consistency samples (default `3`, cap `5`; `N=1` disables the ensemble). |
| `--consistency <N>` | Alias for `--samples`.                                                                   |

By default the analyzer uses the headless `claude -p` model backend when
`claude` is on your `PATH`, and falls back to the heuristic backend otherwise.
The `--samples`/`--consistency` flag applies only to the model path; the
heuristic path ignores it. See
[Analyzer: model backend + self-consistency](#analyzer-model-backend--self-consistency)
and [Limitations](docs/limitations.md).

### Meta

| Flag                  | Description                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--help`, `-h`        | Show help and exit `0`.                                                                                                             |
| `--version`           | Print version and exit `0`.                                                                                                         |
| `--token-cap <N>`     | Replacement-tail token cap (default: `800`).                                                                                        |
| `--resume-smoke-test` | Run a real, tool-free loader canary that verifies returned session identity and exact prior corrective user message (default: off). |

### Subcommands

| Command        | Description                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| `/wash doctor` | Report the Wash version, Claude version, inferred project root, session location, and adapter compatibility. |

### Real compatibility canary

Run the complete create, wash, and resume check against your installed Claude
Code with:

```bash
npm run canary:real
```

This uses the authentication already configured for the local `claude` command;
it does not specifically require an API key. It makes real model calls and
consumes usage from the configured account or provider. The temporary project
and disposable sessions are removed when the check finishes.

### Exit codes

| Code | Meaning                                                        |
| ---- | -------------------------------------------------------------- |
| `0`  | Success / dry-run / help.                                      |
| `2`  | Validation failed.                                             |
| `3`  | Abort (unknown record in modified region / no clone possible). |
| `4`  | Usage error.                                                   |

---

## Safety notes

- The original session is evidence — it is never modified.
- The valid prefix is preserved exactly except for required clone identity and
  leaf reconciliation fields.
- `/wash` cleans the _conversation_, not the _repository_. If the abandoned path
  left changes on disk, the replacement tail says so; revert or reconcile them
  before resuming.
- The helper adds its backup and selected in-project manifest directories to
  `.gitignore` before writing private artifacts; it performs no source-code or
  git-history mutation.

The checked-in [evaluation corpus](evaluation/README.md) defines logical-turn,
asymmetric boundary metrics and reviewer/resume outcome reporting. Its fixtures
are regression data, not a held-out accuracy claim.

See [docs/limitations.md](docs/limitations.md) for the full list of known
limitations and [docs/compatibility.md](docs/compatibility.md) for the adapter
support matrix. Maintainers should follow the
[hardening and release workflow](docs/hardening-workflow.md).
