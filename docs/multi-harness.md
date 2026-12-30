# Pi and Codex recovery

Start with the [build and launch instructions](../README.md). Keep the native source idle. Neither host needs a Wash skill or a separate installer.

## Pi: the active branch

In ordinary interactive Pi 1.10.0, `/wash` uses the current saved branch, not its siblings. If you know the ID, you can open it directly from the saved workspace. For a custom session directory:

```sh
pi -e "$WASH/packages/pi/extension.ts" --session "$SOURCE_ID" --session-dir "$DIR"
```

The saved file and the directory Pi will fork into must both be outside the workspace. Wait for pending input and tools to finish. Only completed assistant stops after a user turn with closed tool pairs qualify. An earlier cut can precede compaction, but Wash won't offer cuts through a compaction or context edit.

Pi can veto the fork. If switching fails, Wash doesn't send. During teardown look for the reported target ID and picker; a fatal switch can exit Pi. If the target is known, recover with the printed `pi --session` command, **including `--session-dir`**. If IDs disagree, inspect history with the picker instead.

On a successful switch, Wash checks the replacement and retained history, then sends there once with prompt templates disabled. Stay in that session. The **Correction observed once** notice appears as a warning so Pi's own fork status won't replace it. It describes the new user message seen on the active branch, not an independent disk check. Extensions can intercept, delay or change input; don't resend if the notice is missing or delivery is uncertain.

## Codex: the first turn runs inside Wash

Wash starts `codex app-server` over private standard streams. It reads the saved thread without resuming it and follows every page of turns. If turn C was interrupted or failed, completed answers in A and B can still be selected, but C and every later turn are off limits. Partial history, a turn still in progress or an open tool call can block the whole review. A standalone compaction is history, not a selectable answer. Thread attachments, workspace settings and permissions newer than the cut may apply.

Wash requests a persistent fork and changes only the approval reviewer to `user`, even if the parent used `auto_review`. It checks the returned identity, directory, idle state, routing, sandbox and approval policy **before** starting the correction. It accepts recognized `readOnly` or `workspaceWrite` limits and `untrusted`, `on-request`, `never` or recognized granular policies. It stops on missing, unsafe or unexpected limits rather than overriding them. The native summary cannot establish identical parent permissions.

During that turn, Wash shows agent excerpts and tool status. It cancels command and file approvals, grants no additional permissions and refuses unsupported interactions. This can interrupt the whole reply. Actions already allowed can still run; Ctrl-C doesn't guarantee they stopped. Wash reports seeing the exact user message separately from the reply (`completed`, `interrupted`, `failed` or `unknown`). Neither proves persistence.

Use [the recovery commands](limitations.md#after-a-stop-or-interruption) to inspect and continue on the same fork. Check approvals again on resume: user routing persisted in the [tested App Server case](compatibility.md), not necessarily in the interactive CLI.
