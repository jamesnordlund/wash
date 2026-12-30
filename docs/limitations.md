# Limits and recovery

## Before confirmation

Wash offers completed answers, not arbitrary messages. The selected answer stays. A cut at the end omits nothing. Excerpts can be shortened; they aren't the full context the host will load. Native compaction can preserve earlier reasoning, and a fork doesn't reverse earlier changes to files, Git, external services or permissions.

Check the source and cut on the [review screen](../README.md). Each logical correction line appears as a JSON string: `""` is an empty line and a trailing ↩ outside the text marks a display wrap, not a newline. Quotes and display escapes aren't added to your prompt. Use plain text with LF line breaks; tabs, controls and some invisible characters can block review. Paste only in the editor. Resizing or ambiguous input can cancel the review.

Wash checks the selected history again before forking. It can refuse a changed or ambiguous source, incomplete turn, open tool call or unsupported history rather than guess. Keep the source idle until the operation finishes. Wash neither generates a summary nor makes an extra model call to choose a cut or write a correction.

## After a stop or interruption

1. **No fork.** Cancellation before confirmation, failed preflight or a definite Pi veto leaves the correction unsent. Resolve the reason before starting a new review.
2. **Known fork, definitely unsent or rejected.** Keep that fork. A failed switch, launch or policy check can leave a saved prefix. Check its identity, history, workspace and permissions. Resolve the cause and continue there, not by creating another fork.
3. **Uncertain creation, identity or delivery.** Stop. Use the native picker or history to locate the fork and inspect the last retained turn and next user message. Treat conflicting IDs as unverified. If the correction is present, continue there without repeating it. If input changed or the result remains unclear, don't retry. No reply, a nonzero exit or a lost terminal is **not** proof the message was absent.

For a **verified** fork, use its ID, not the source ID, from the same workspace and profile. Use the printed command when available. These commands carry no prompt:

- Pi: `pi --session "$FORK" --session-dir "$DIR"` with the directory used for the fork. Picker: `pi --resume --session-dir "$DIR"`.
- Claude: `claude --resume "$FORK"`. Picker: `claude --resume` (some [programmatic sessions](claude-code.md) aren't listed).
- Codex: `codex resume "$FORK"`. Picker: `codex resume --include-non-interactive`. Check routing and native permissions before continuing.

Wash never retries or independently reopens a sent fork to prove persistence. Check the [host evidence](compatibility.md) before relying on any recovery path.
