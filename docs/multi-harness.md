# Pi and Codex recovery

Start with the [build and launch instructions](../README.md). Keep the native source idle. Neither host needs a Wash skill or a separate installer.

## Pi: the active branch

In ordinary interactive Pi, `/wash` accepts stable versions `>=1.10.0 <2.0.0` and uses the current saved branch, not its siblings. If you know the ID, you can open it directly from the saved workspace. For a custom session directory:

```sh
pi -e "$WASH/packages/pi/extension.ts" --session "$SOURCE_ID" --session-dir "$DIR"
```

The saved file and the directory Pi will fork into must both be outside the workspace. Wait for pending input and tools to finish. A completed assistant answer after a user turn can qualify even after context edits or compaction. Tool calls and results must stay paired in the saved branch and in the messages Pi would restore at the selected cut. Wash checks that second view before forking: an edit can hide a result, or compaction can hide its call.

Pi can veto the fork. A fatal switch (rebind) can exit Pi before it supplies a replacement session. In that case, if Wash identified the saved target and reports the correction unsent, verify the fork before using the printed `pi --session` command, **including `--session-dir`**. Once Pi supplies a replacement, that earlier ID alone isn't enough. If the replacement can't be verified, Wash doesn't send. Inspect the picker (`pi --resume --session-dir "$DIR"`) without selecting a disputed target.

Wash verifies the replacement session, the ordered entry IDs through the cut (excluding labels) and the messages Pi would restore. Pi can move labels and adjust compaction anchors without changing those messages. Wash sends once in the verified replacement with prompt templates disabled.

Stay in that session. The **Correction observed once** notice appears as a warning so Pi's own fork status won't replace it. It describes the new user message seen on the active branch, not an independent disk check. Extensions can intercept, delay or change input; don't resend if the notice is missing or delivery is uncertain.

## Codex: native resume

Wash starts `codex app-server` over private standard streams. Because goal deferral is experimental, Wash accepts only stable Codex `>=0.179.0 <0.180.0`. Before browsing, Wash checks that the server's `userAgent` starts with `wash/0.179.<patch>` (for example, `wash/0.179.1`). This is the server version, not Wash's client version (`0.3.1`). Wash ignores optional whitespace-separated metadata but rejects a second `wash/<version>` token, even an identical one.

Wash reads all pages without resuming the source. Failed and interrupted turns aren't cuts, but a later completed answer can qualify if the retained history is complete and tools have finished. A standalone compaction isn't an answer. Active turns or duplicate turn IDs block review.

Codex treats `!` as a shell escape if it's the **first character**, even after `--`. Wash blocks it before confirmation. It doesn't trim the correction: a later `!`, even after a space or newline, stays literal. Other processes may read the correction in the argument list. Thread attachments may survive the cut.

1. Wash requests a persistent fork through the chosen turn and defers goal continuation at creation to prevent work before the correction. Codex can copy the **current** goal even if set after the cut. Deferral alone doesn't prevent that goal from redirecting this correction or later work.
2. The first reported ID is provisional. Wash checks the fork reply for a distinct, saved, idle child of the source in the same workspace. It clears the goal **only on that child** and requires an explicit `goal: null` on readback. The source goal stays intact.
3. Wash checks for conflicts and unexpected work through clean App Server shutdown. Only then does it launch the same local executable once as `codex --no-daemon resume ID -- D`. Wash supplies the fork ID and passes your correction (`D`) as one literal argument without a shell. Don't run this command yourself.

This is Wash's only Codex handoff. The interactive CLI runs its server in-process. It neither starts nor connects to a shared daemon, and `--remote` is incompatible. The fork stays on disk by ID regardless of daemon lifetime.

Codex inherits your working directory and environment. Your current local configuration and workspace trust settings apply. Check them before confirming: network policy, approvals (including automatic approvals) and prompts may differ from the source session. `--no-daemon` doesn't bypass these controls. Codex can submit immediately, run commands and change files.

If anything is uncertain, [inspect native history without resuming](limitations.md#after-a-stop-or-interruption). Even cancellation can leave a fork with a copied goal.
