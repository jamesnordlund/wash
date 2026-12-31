# Wash

Wash forks a saved conversation at the last answer you want to keep. You choose that answer and write the next user message. For example, keep the agent's diagnosis, drop the wrong fix and the debate that followed, and ask for a smaller change.

**Wash doesn't roll back files or Git.** It leaves the original session intact. After confirmation the agent can act immediately under native permissions, including automatic approvals. Claude and Codex receive your correction **in process arguments** that other processes may read. Don't include secrets. Start with a disposable session. [Interactive delivery through Wash](docs/compatibility.md) worked in one isolated Codex check and remains unverified for Claude.

## Build first

Build the experimental `0.3.1` candidate from source. Use a trusted checkout, a current Node.js 22 or 24 and npm 10.9.8. Pi 1.10.0 requires Node 22.19 or newer. In a POSIX shell:

```sh
cd /absolute/path/to/Wash
npm ci --ignore-scripts
npm run build
WASH=$(pwd -P)
cd /absolute/path/to/the/saved/workspace
```

Keep the checkout and its build together; Pi also imports files from `dist/`. Rebuild after updates. Run **one** of the following workflows yourself in that same shell, from the exact source directory, not from an agent tool.

- Use a private terminal with bracketed paste, at least 64 columns × 14 rows for the CLI or 40 × 14 for Pi. Don't redirect streams.
- Have the chosen host already installed and configured. Use a stable `PATH` of trusted absolute directories, not workspace executables. Keep the same profile and private native storage outside the workspace (Pi session directory, `CLAUDE_CONFIG_DIR` or `~/.claude`, `CODEX_HOME` or `~/.codex`).
- Use an idle, saved local source. Don't change it during review: rechecking and forking are separate operations. Check the files, permissions, hooks and account first. Normal provider usage can cost money.

## Choose a source

Wash accepts stable Pi and Codex releases in the ranges below. Earlier [native checks](docs/compatibility.md#what-was-exercised) covered Pi 1.10.0 and Codex 0.179.0.

### Pi `>=1.10.0 <2.0.0`

```sh
pi -e "$WASH/packages/pi/extension.ts"
```

Use `/resume` to pick the saved session, [`/session`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/usage.md#continue-or-start-over) to check its ID, then `/wash` on the active branch. For custom storage add `--session-dir "$DIR"` at launch, using the original absolute directory.

Browse with **Previous turn** or **Next turn**, then choose **Use this cut**. Follow the editor's newline and review keys. Choose **Continue review** through the pages, then **Edit**, **Cancel** or **Fork and send**. Esc cancels. Pi can keep answers after context edits or compaction. Wash [checks what Pi would restore](docs/multi-harness.md#pi-the-active-branch) before forking and verifies the new session before sending.

### Claude Code 2.1.358

In the source session (picker: `claude --resume`), use [`/status`](https://github.com/anthropics/claude-code/blob/v2.1.358/CHANGELOG.md?plain=1#L66) to get the full session ID. Exit to the shell and set `SESSION_UUID` to that lowercase UUID.

```sh
node "$WASH/dist/cli/bin.js" claude "$SESSION_UUID"
```

The Agent SDK 0.3.358 forks locally. Wash launches interactive Claude with your existing environment. Claude can expand shortcuts, so Wash rejects `@` anywhere and `/` or `!` as the first nonspace character. Watch for startup prompts. Account selection, subscription use and billing are unverified. [Claude limits](docs/claude-code.md)

### Codex `>=0.179.0 <0.180.0`

Wash stays on the 0.179 line because the API for deferring goal continuation is experimental.

In the source thread (picker: `codex resume`), open `/status` and find the **Session** tab or section. Copy its [Session](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/status/card.rs#L881-L887) ID, not **Forked from**. Exit to the shell and set `THREAD_UUID` to that full lowercase UUID.

```sh
node "$WASH/dist/cli/bin.js" codex "$THREAD_UUID"
```

Wash rejects `!` as the very first character of a correction because Codex treats it as a shell escape. Thread attachments may survive the cut.

Wash defers goal continuation when forking, clears the copied goal **only on the verified fork** and checks that it's gone. After a clean App Server shutdown, Wash opens the fork locally with `codex --no-daemon resume` and passes your correction. Stay in that terminal; don't send it yourself. [How the fork works](docs/multi-harness.md#codex-native-resume)

## Terminal keys for Claude and Codex

1. Start at the latest eligible answer. Compaction can retain earlier reasoning; check the excerpts. Use **p** for the previous cut and **n** for the next page or cut. On the last page press **Enter** to choose.
2. Type or paste a nonblank correction. **Enter** inserts a newline; **Backspace** deletes from the end; **Ctrl-U** clears. Press **Ctrl-R** separately to review.
3. Check the source, workspace, last retained answer, first omitted item (`none` at the end) and every line of the correction. **n** advances pages; **e** returns to editing. Review again after edits. Press **Ctrl-F** on the final page only to **Fork and send**.

Before confirmation, **Ctrl-C** or **Ctrl-D** cancels without a fork or send. Outside the editor, **q** also cancels.

## If something goes wrong

**Don't repeat the correction or run Wash again to fix a missing reply.** Inspect native history without resuming, even if Codex prints a resume command. A provisional ID isn't a recovery target. If Codex may have created a fork, even on cancellation, a copied goal may persist and redirect work. Before resuming, safely identify the fork, clear its goal if needed and verify absence with native controls. See [limits and recovery by phase](docs/limitations.md).

Upgrading? Disable old skills, plugins and extensions separately. Nothing migrates. To back out, stop invoking Wash and unload the extension. Native forks and any agent changes remain.

[Security](SECURITY.md) · [Support](SUPPORT.md) · [Contributing](CONTRIBUTING.md) · [Manual checks](docs/hardening-workflow.md) · [Offline evaluation](evaluation/README.md)
