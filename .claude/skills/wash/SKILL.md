---
name: wash
description: Create a reviewed, resumable clone of the active Claude Code session when its recent context has become contaminated by a failed path, incorrect assumptions, or repeated unproductive work. Use only when the user explicitly invokes /wash or asks to wash, clean, or reconstruct the current session while preserving its valid prefix.
---

# Wash the active session

Run the bundled Wash helper to preserve the valid session prefix, replace the
contaminated suffix with evidence-linked first-person constraints, and produce a
new resumable Claude Code session. Never rewrite the source transcript directly.

## Run Wash

1. Map the user's arguments onto the helper flags:
   - no arguments: `--mode auto`
   - `doctor`: run the helper with `doctor` and return its diagnostics
   - `open` or `closed`: `--mode open` or `--mode closed`
   - bare explanatory text: `--hint "<text>"`
   - pass through recognized flags such as `--dry-run`, `--force`,
     `--conservative`, `--aggressive`, `--since`, `--before`, `--after`,
     `--keep`, `--avoid`, `--turn`, `--samples`, `--project-root`, and
     `--resume-smoke-test`
2. From the project being washed, run:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/run.mjs" <mapped flags>
   ```

3. Let the user complete the mandatory boundary and claim review. Do not approve
   it on the user's behalf.
4. Return the exact `claude --resume <session-id>` command printed by the helper.

## Guardrails

- Prefer automatic boundary detection. Use `--turn` only when the user supplies
  an exact logical turn.
- Treat hints as guidance, not transcript facts.
- Keep first-person framing in the replacement context. Prior-agent-failure
  framing belongs only in the external manifest.
- Stop if validation or compatibility recognition fails. Do not improvise a
  transcript edit or present a failed candidate as resumable.
- Remind the user that Wash changes the conversation clone, not repository files.
  Any abandoned changes on disk still need reconciliation.
