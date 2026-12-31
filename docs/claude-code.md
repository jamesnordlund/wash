# Claude Code recovery

Use the [terminal workflow](../README.md#claude-code-21358), not a Claude skill. The executable must be available as `claude` on a trusted absolute PATH entry. Keep the original workspace and account. If [Claude's session picker](https://code.claude.com/docs/en/sessions#where-the-session-picker-looks) omits a print or SDK session, use the full `session_id` from an existing JSON result or the official SDK's `listSessions({ dir, includeWorktrees: false })` metadata (`sessionId`, `cwd`). Never select by recency alone.

## Why a source may be refused

Wash checks the saved working directory and reads the main conversation through the local Agent SDK, including system rows. It groups each answer's fragments and matches tool calls to results. A cut uses the UUID of the **final fragment** of a completed `end_turn` answer. An apparent ending doesn't count if the same response ID appears again, even beyond a system row.

Wash stops offering cuts at the first unsupported or unfinished group. An independent earlier answer can still qualify before a partial tool batch, image or document input, refusal or `stop_sequence`. A duplicate message UUID or conflicting session or ancestry anywhere can invalidate the whole review.

Wash 0.3.0 doesn't support recovery of Claude sessions interrupted during tool use.

Wash doesn't cross a system row, even if it looks informational. Compaction and API errors both produced SDK rows with `message: undefined`. Wash can't reliably distinguish a duration notice from a change to the context Claude would restore.

## What confirmation authorizes

The SDK's `forkSession` keeps history through the chosen message UUID. Wash prints the new session ID, returns the terminal to Claude and passes `--resume`, the fork ID, `--` and the correction as separate arguments, without a shell. The separator doesn't disable Claude's own prompt handling. The correction is visible to processes that can read the argument list.

Wash passes through the existing environment. It doesn't run an SDK model query, add credentials, select a billing method or fall back to print mode. Check the account and read any startup prompt, such as [“Resume this conversation?”](https://code.claude.com/docs/en/sessions#resume-usage-limit-dialog). Interactive startup, automatic submission, exact text, authentication, subscription use and billing remain [unverified](compatibility.md).

Neither process exit nor a waiting prompt proves what was submitted. **Don't press Enter to repeat a possibly submitted correction.** [Inspect native history without resuming](limitations.md#after-a-stop-or-interruption).
