# Limits and recovery

## Before confirmation

Wash offers completed answers, not arbitrary messages. The selected answer stays. A cut at the end omits nothing. Excerpts can be shortened; the first omitted item may have only a type label. The review doesn't show the full context the host will load. Native compaction can preserve earlier reasoning, and a fork doesn't reverse earlier changes to files, Git, external services or permissions.

Check the source and cut on the [review screen](../README.md). Each logical correction line appears as a JSON string: `""` is an empty line and a trailing ↩ outside the text marks a display wrap, not a newline. Quotes and display escapes aren't added to your prompt. Use plain text with LF line breaks; tabs, controls and some invisible characters can block review. Paste only in the editor. Resizing or ambiguous input can cancel the review.

Claude and Codex receive the correction in process arguments that other processes may read. Don't include secrets. Check [Claude's shortcut restrictions](../README.md#claude-code-21358) and [Codex's shell escape and goal handling](multi-harness.md#codex-native-resume).

Wash rechecks the entire active Pi branch or the full history returned by Claude or Codex, including omitted rows. A change even after the cut stops the fork. The retained history must be unambiguous, with complete tool pairs. An unsupported tail needn't rule out earlier answers. Keep the source idle: the check and fork are separate operations. Wash neither generates a summary nor makes an extra model call to choose a cut or write a correction.

## After a stop or interruption

**Don't resend or retry.** If creation, identity, shutdown or delivery is uncertain, inspect native history **without resuming**. Check the source, workspace, retained answer and next user message. A provisional or conflicting ID isn't a recovery target. Once an interactive CLI starts, even a successful exit doesn't establish delivery or persistence. A missing or interrupted reply doesn't mean the correction is absent.

**Codex:** If a fork may exist and you can't verify which child it is or that its goal is absent, a copied goal may persist and redirect work. This includes cancellation, `child unknown` and conflicts during shutdown. Before resuming, safely identify the child, clear its goal if needed and verify absence with native controls. Neither deferral nor a successful clear alone proves absence. Never clear the source goal. If any doubt remains, stop.

- **No fork.** Cancellation before confirmation, failed preflight or a definite Pi veto leaves the correction unsent.
- **Verified fork, definitely unsent.** If the interactive CLI never started or Pi failed to switch to a known target, preserve the existing fork. Check its history and permissions. For [Pi switch failures](multi-harness.md#pi-the-active-branch), distinguish a known target at exit from an unverified replacement.

Use a recovery command **only for a verified, safe fork with known delivery status** in the same workspace and profile. Prefer the command printed by Wash when available. These examples take the fork ID, **not** the source ID, and no prompt:

- Pi: `pi --session "$FORK" --session-dir "$DIR"` with the directory used for the fork.
- [Claude](claude-code.md): `claude --resume "$FORK"`.
- Codex: Use `codex --no-daemon resume "$FORK"` only if you know interactive Codex never started, the App Server shut down cleanly and you've verified the fork has no goal.

Wash never retries or independently reopens a sent fork to prove persistence. Check the [host evidence](compatibility.md) before relying on any recovery path.
