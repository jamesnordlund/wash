# Wash

**Pick a point, write a correction, and review it locally.** Wash is a pre-alpha tool for manual conversation recovery, not a workspace rollback. Claude Code and Pi are supported for preview only. Codex offers a separate manual handoff.

> [!WARNING]
> Use a trusted checkout and start with disposable sessions. The original session remains sensitive. Automatic cut and correction suggestions are not distributed.

## Quick start

### Install the Claude Code `/wash` skill

Claude Code **2.1.332 is preview-only**: no protected approval, native context readback, clone, or resume command. Installation requires a safe, owned destination on local macOS APFS, a working system `/usr/bin/python3`, Node.js 22+, and npm. From the Wash checkout:

```sh
npm ci --ignore-scripts
npm run install:skill
```

`/wash` explains how to select an exact saved session. Browse it yourself in a private terminal from the exact saved workspace. With the default user-wide install, run:

```sh
node "$HOME/.claude/skills/wash/scripts/run.mjs" preview --session SESSION_UUID
```

The launcher stays local; the Claude skill interaction itself does not. Don't paste transcript excerpts or your correction into the skill. See the [Claude Code guide](docs/claude-code.md) for cut selection, project-only installation, interrupted-install recovery, and refusal of unsupported sources.

### Pi

Build with Node.js 22+ and npm:

```sh
npm ci --ignore-scripts
npm run bundle:pi
```

[Load the built extension](docs/multi-harness.md#preview-an-active-saved-session) in **Pi 1.6.0 on macOS**. In your own private, idle Pi terminal, enter `/wash` to browse cuts on the active saved branch and edit and review a full multiline correction. Wash does not call a provider, write session or audit files, or inject the draft into chat. After review, choose **Show correction for manual copy** to display the draft for copying yourself. The workspace advisory is separate from the message. There is no approval, publication, or resume handoff.

### Codex: manual handoff only

Tested on **Codex 0.172.0**. The skill drafts a short continuation message; it
**does not fork a session, preserve its prefix, or return a resume command**.

```sh
codex plugin marketplace add /absolute/path/to/Wash/packages/codex-handoff
codex plugin add wash-handoff@wash-local
```

1. In the Codex chat you want to leave, enter `$wash-handoff:wash-handoff` and add any constraints you want to carry forward.
2. Review the draft labeled **Manual handoff — no clone created**. Edit it or answer any follow-up question if needed.
3. Paste only the approved draft into a fresh Codex chat. You do not paste the original conversation.

See the [Codex handoff guide](docs/multi-harness.md#manual-codex-handoff) for
removal and limitations, or [why verified clones are still blocked](docs/multi-harness.md#codex-clone-publication-remains-blocked).

## Compatibility and development

- [Compatibility and evidence](docs/compatibility.md)
- [Limitations](docs/limitations.md) and [security policy](SECURITY.md)
- [Maintainer workflow](docs/hardening-workflow.md) and [evaluation fixtures](evaluation/README.md)

Run `npm run verify` for repository checks, fixture evaluation, and the packaged Claude launcher smoke. That smoke checks the launcher. The [compatibility evidence](docs/compatibility.md) describes the separate Claude CLI print and Pi installed terminal checks. Automatic suggestions are development-only; fixture results do not satisfy the held-out release gate.
