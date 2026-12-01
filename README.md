# Wash

**Pick a point, write a correction, and review it locally.** Wash is a pre-alpha tool for manual conversation recovery, not a workspace rollback. Claude Code and Pi are preview-only. Codex provides a separate manual handoff.

> [!WARNING]
> Use a trusted checkout and disposable sessions. The original session remains sensitive. Native Pi publication and automatic cut/correction suggestions are not distributed. The held-out suggestion gate remains `blocked-no-held-out-evidence`.

## Quick start

### Install the Claude Code `/wash` skill

The supported Claude profile is **Claude Code 2.1.332 on macOS using `sdk-cli` saved transcripts**. Wash provides saved-text preview only: no protected approval, native-context readback, clone, or resume command. Installation requires a safe owned destination on local macOS APFS, a working system `/usr/bin/python3`, Node.js 22+, and npm.

```sh
npm ci --ignore-scripts
npm run install:skill
```

`/wash` explains how to select an exact saved session. Browse it yourself in a private terminal from the exact saved workspace. With the default user-wide install:

```sh
node "$HOME/.claude/skills/wash/scripts/run.mjs" preview --session SESSION_UUID
```

The launcher stays local; the Claude skill interaction itself does not. Do not paste transcript excerpts or corrections into the skill. See the [Claude Code guide](docs/claude-code.md) for the exact profile, project-only installation, recovery, and refusal behavior.

### Pi: restricted preview and manual copy

Build with Node.js 22+ and npm:

```sh
npm ci --ignore-scripts
npm run bundle:pi
```

The supported Pi profile is **exact Pi 1.6.0 on macOS**, launched locally from the saved workspace with the complete restricted flag, session, settings, TTY, and terminal profile documented in the [Pi guide](docs/multi-harness.md#launch-the-exact-supported-pi-profile). Unsupported or undetectable launches refuse before Wash reads the saved-session source.

In the supported profile, enter `/wash` to browse cuts on the active saved branch and write and review a full multiline correction. Wash makes no provider request, writes no session/audit/clone/workspace content, and injects no draft into chat. After review, choose **Show correction for manual copy** and copy it yourself. Native publication remains held because Pi may render saved fields before Wash can establish a safe review surface.

### Codex: manual handoff only

The source-distributed Codex plugin is version `0.1.0`; its supported mechanics smoke requires **Codex 0.172.0**. The skill drafts a short continuation message. It does not fork a session, preserve its prefix, create or switch a chat, or return a resume command.

```sh
codex plugin marketplace add /absolute/path/to/Wash/packages/codex-handoff
codex plugin add wash-handoff@wash-local
```

1. In the source chat, enter `$wash-handoff:wash-handoff` and add any constraints to carry forward.
2. Review and edit the draft labeled **Manual handoff — no clone created.**
3. Paste only the approved draft into a fresh Codex chat yourself.

The committed loopback smoke checks installation and chat mechanics with a canned provider response. It is not a named-model run and does not establish grounding quality or native continuation. See the [multi-harness guide](docs/multi-harness.md#manual-codex-handoff).

## Development and release evidence

- [Compatibility and evidence categories](docs/compatibility.md)
- [Limitations](docs/limitations.md) and [security policy](SECURITY.md)
- [Manual clean-candidate workflow](docs/hardening-workflow.md)
- [Evaluation fixtures and blocked suggestion gate](evaluation/README.md)

`npm run verify` is a development convenience, not an aggregate release verifier or readiness record. Follow the [manual workflow](docs/hardening-workflow.md) for the clean-candidate sequence, artifact capture, invalidation rules, and requester-only Gate 5.
