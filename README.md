# Wash

**Verified, resumable session washes for Claude Code and Pi. Optional manual handoff for Codex.**

`/wash` proposes where a session went off-track. After you approve the cut and
correction, Wash keeps the good prefix in a new native session, replaces the
rest with an exact first-person corrective user message, and gives you a resume
command. It leaves the original session unchanged and does not roll back files
or Git history.

> [!WARNING]
> Wash is pre-alpha and available from a trusted checkout, not an npm registry.
> Start with a disposable session and review the proposed cut and correction.

## Quick start

Choose **[Claude Code](#install-the-claude-code-wash-skill)**, **[Pi](#pi)**, or
**[Codex](#codex-manual-handoff-only)**. Run the install commands from your Wash
checkout, replacing `/absolute/path/to/Wash` with its actual path. Building the
Claude Code or Pi package requires Node.js 22+ and npm.

### Install the Claude Code `/wash` skill

```sh
npm ci --ignore-scripts
npm run install:skill
```

1. Type `/wash` in the Claude Code session you want to wash. To preview without writing, use `/wash --dry-run`.
2. Review the cut and the exact correction. Approve only if both are right.
3. Run the printed `claude --resume <clone-id>` command in your terminal to continue the clone.

The default install is user-wide (`~/.claude/skills/wash/`). See the
[Claude Code guide](docs/claude-code.md) for project-only installation, hints,
flags, and the v0.3 audit manifest.

### Pi

Use **Pi 1.6.0**; Wash’s installed workflow was tested on macOS. This integration
uses Pi’s configured model and does not require Claude Code.

```sh
npm ci --ignore-scripts
npm run bundle:pi
pi install /absolute/path/to/Wash/build/pi
```

1. Type `/wash` in the idle, saved Pi session you want to wash. Pi asks before sending bounded, redacted excerpts to its configured model. Use `/wash --heuristics-only` to stay offline.
2. Review the retained entry and exact correction, then approve or cancel.
3. Run the printed `pi --session <clone-id>` command in your terminal. If you used a custom `--session-dir`, resume from the same workspace with that directory.

Pi loads the package from the installed path. Keep it there or copy it to a
durable location before installing: `npm run verify` and the Claude bundle clean
`build/`. See the [Pi guide](docs/multi-harness.md#review-and-resume) for entry
selection, cancellation, and the audit.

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

- [Compatibility and tested versions](docs/compatibility.md)
- [Claude Code limitations](docs/limitations.md) and [Pi verification and limits](docs/multi-harness.md#verification-and-remaining-limits)
- [Evaluation fixtures](evaluation/README.md) and [maintainer workflow](docs/hardening-workflow.md)

From the checkout, `npm run verify` runs formatting, lint, type checks, tests,
fixture evaluation, and the Claude skill smoke. The
[installed Pi smoke](docs/multi-harness.md#verification-and-remaining-limits) is
run separately.
