# Claude Code recovery

Use the [terminal workflow](../README.md#claude-code-21358), not a Claude skill. The executable must be available as `claude` on a trusted absolute PATH entry. Keep the original workspace and account. If [Claude's session picker](https://code.claude.com/docs/en/sessions#where-the-session-picker-looks) omits a print or SDK session, use the full `session_id` from an existing JSON result or the official SDK's `listSessions({ dir, includeWorktrees: false })` metadata (`sessionId`, `cwd`). Never select by recency alone.

## Why a source may be refused

Wash checks the saved working directory and reads the main conversation through the local Agent SDK, including system rows. It groups fragments of one answer and matches tool calls to results. Only the last row of a completed `end_turn` is eligible. Unsupported content, system rows, ambiguous ancestry, missing results or an unfinished turn can block the entire review. Compacted history is unsafe here: the visible messages may differ from the prefix the SDK would restore.

## What confirmation authorizes

The SDK's `forkSession` keeps history through the chosen message UUID. Wash prints the new session ID, returns the terminal to Claude and passes `--resume`, the fork ID, `--` and the correction as separate arguments, without a shell. The separator doesn't disable Claude's own prompt handling. The correction is visible to processes that can read the argument list.

Wash inherits the environment and existing authentication. It doesn't run an SDK model query, add credentials, select a billing method or fall back to print mode. Check the account and read any startup prompt, such as [“Resume this conversation?”](https://code.claude.com/docs/en/sessions#resume-usage-limit-dialog). If Claude starts, neither process exit nor a waiting prompt proves what was submitted. **Inspect the fork before acting; don't press Enter to repeat a possibly submitted correction.** See [recovery](limitations.md#after-a-stop-or-interruption) and [interactive evidence limits](compatibility.md).
