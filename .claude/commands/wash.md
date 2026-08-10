---
description: Whitewash a contaminated coding-agent session into a clean resumable clone
argument-hint: "[open|closed] [semantic hint] [--review] [--dry-run]"
---

# /wash — whitewash the current session

You are running the `/wash` command. The user wants to clone the current coding-agent
session into a **whitewashed resumable session**: preserve the valid early turns
exactly, find where the session likely went off-track, remove the contaminated tail,
and replace it with a concise **first-person corrective user message** so the resumed
agent continues cleanly without being anchored on prior failure.

User arguments (may be empty): `$ARGUMENTS`

## What to do

1. **Interpret the arguments.** Map them to helper flags:
   - bare `/wash` → `wash-session --mode auto`
   - `/wash open` → `--mode open`; `/wash closed` → `--mode closed`
   - free-text like `/wash the API surface discussion went wrong` → pass it as the
     semantic hint: `--hint "the API surface discussion went wrong"`
   - `/wash --review` → `--review` (review is mandatory in all modes);
     `/wash --dry-run` → `--dry-run`
   - pass through any other recognized flags (`--conservative`, `--aggressive`,
     `--since/--before/--after/--keep/--avoid`, `--turn N`, `--output-dir`).
2. **Never ask the user to count turns.** Contamination-boundary detection is automatic.
   If the user gave a semantic hint, use it to steer detection — do not demand a turn
   number.
3. **Use the semantic hint** (if provided) as guidance for where the session went bad.
4. **Run the wash helper**, not a hand-written summary. Prefer the global bin; fall
   back to the built helper inside the Wash repo:
   ```bash
   # If `wash-session` is on PATH (globally linked), run it from the project to wash:
   wash-session <mapped flags>

   # Otherwise, from the Wash repo root — build once on first use, then run:
   [ -f dist/cli/bin.js ] || { npm install && npm run build; }
   node dist/cli/bin.js <mapped flags>
   ```
   Run it from the root of the project whose session you want to wash (or pass
   `--input <path>`), so it discovers the right session and writes the backup and
   manifest under that project's `.claude/washes/`. When run from inside a Claude
   Code session, the helper resolves the active session exactly via the
   `CLAUDE_CODE_SESSION_ID` environment variable — do not work around ambiguity
   with `--input` unless washing a *different* session than the current one.
5. **Prefer automatic boundary detection.** Only fall back to `--turn N` if the user
   explicitly insists on a specific turn.
6. The helper opens a mandatory review. Let the user choose a surfaced legal
   boundary and keep, edit, or drop evidence-linked claims. Only after approval
   does it create a new whitewashed resumable session clone; it never edits the
   original.
7. The helper **writes a wash manifest** (JSON + Markdown) under `.claude/washes/` for
   audit. Do not inject the manifest into the resumed context.
8. **Report the resume command/path** the helper prints on stdout (e.g.
   `claude --resume <new-session-id>`), so the user can `/resume` into the clean clone.
9. **Never overwrite the original session.** If the helper reports it could not clone
   safely, relay that and stop — do not improvise a destructive edit.
10. **Avoid direct transcript rewriting** unless the helper itself confirms it is safe
    (it validates the clone before exposing it). If validation fails, surface the error
    report and do not present the session as resumable.
11. **Ensure first-person framing.** The active whitewashed session must read as the
    user's own constraints ("I have already ruled out …", "I know … does not hold"),
    **never** as "a prior agent failed" / "the previous assistant" / "the removed
    transcript" framing. That framing belongs only in the audit manifest.

## Modes (quick reference)

- `open` — the bad path is unresolved; steer away from it, re-investigate a new route.
- `closed` — the correct path is known but the transcript is polluted; keep the canonical
  direction (only if evidence-backed) and rule out the dead ends.
- `auto` — infer open vs. closed from transcript evidence (tests passed / user confirmed
  / verified final implementation → closed; otherwise open).

## Safety reminders

- The original session is evidence — it is never modified.
- The valid prefix is preserved exactly except for required clone identity and leaf references.
- `/wash` cleans the *conversation*, not the *repository*. If the abandoned path left
  changes on disk, the replacement tail says so; advise the user to revert/reconcile
  before resuming.
