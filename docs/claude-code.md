# Claude Code recovery

Use the [terminal workflow](../README.md#claude-code-21358), not a Claude skill. The executable must be available as `claude` on a trusted absolute PATH entry. Keep the original workspace and account. If [Claude's session picker](https://code.claude.com/docs/en/sessions#where-the-session-picker-looks) omits a print or SDK session, use the full `session_id` from an existing JSON result or the official SDK's `listSessions({ dir, includeWorktrees: false })` metadata (`sessionId`, `cwd`). Never select by recency alone.

## Why a source may be refused

Wash checks the saved working directory and reads the main conversation through the local Agent SDK, including system rows. It groups fragments of one answer and matches tool calls to results. Only the last row of a completed `end_turn` is eligible. Earlier answers can remain available before a system row, a recorded interruption outside tool use, a `stop_sequence` or refusal, or a turn with image or document blocks. Wash won't offer cuts that include or cross any of these. Ambiguous ancestry, missing tool results or an unfinished turn can still block the entire review.

Wash 0.3.0 doesn't support recovery of Claude sessions interrupted during tool use.

Even an informational system row can limit selection. In SDK history, compaction and API errors both produced system rows with `message: undefined`. That shape doesn't reliably identify duration notices. The checks didn't establish how often they appear in interactive sessions. Wash doesn't guess: after compaction, visible messages may differ from what the SDK would restore.

## What confirmation authorizes

The SDK's `forkSession` keeps history through the chosen message UUID. Wash prints the new session ID, returns the terminal to Claude and passes `--resume`, the fork ID, `--` and the correction as separate arguments, without a shell. The separator doesn't disable Claude's own prompt handling. The correction is visible to processes that can read the argument list.

Wash inherits the environment and existing authentication. It doesn't run an SDK model query, add credentials, select a billing method or fall back to print mode. Check the account and read any startup prompt, such as [“Resume this conversation?”](https://code.claude.com/docs/en/sessions#resume-usage-limit-dialog). If Claude starts, neither process exit nor a waiting prompt proves what was submitted. **Inspect the fork before acting; don't press Enter to repeat a possibly submitted correction.** See [recovery](limitations.md#after-a-stop-or-interruption) and [interactive evidence limits](compatibility.md).
