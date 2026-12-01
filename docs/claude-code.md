# Wash for Claude Code

**The supported profile is Claude Code 2.1.332 on macOS using `sdk-cli` saved transcripts.** Wash can browse cut boundaries in saved text. It has no protected approval action or independent readback of the context Claude would actually load. It does not generate a correction, publish a clone, or provide a resume command.

## Install the `/wash` skill

Install, upgrade, and recover only on local macOS APFS with a working system `/usr/bin/python3` and an owned, safe canonical destination path free of untrusted ACL grants. Use Node.js 22+ and npm from a trusted checkout:

```sh
npm ci --ignore-scripts
npm run install:skill
```

The checksummed `0.2.0` bundle is built at `build/skill/wash/` and installed at `~/.claude/skills/wash/` by default. For a project-only install:

```sh
npm run install:skill -- --scope project --project-dir /path/to/project
```

The installer refuses to replace an existing installation unless `--force` is supplied. Replacement retains the previous skill under `.claude/.wash-install/` in the selected scope, outside `skills/` discovery. This is an installer backup, not a transcript backup or supported launcher.

Previously installed copies can still contain a legacy publisher. Review both personal and project scopes and manually move historical `wash.backup-*` entries outside skill discovery or remove them. Wash does not automatically migrate or secure old copies. Do not run a legacy launcher.

## Recover an interrupted install

Run the matching command from the checkout with the original scope and project directory:

```sh
node scripts/install-skill.mjs recover --scope personal
node scripts/install-skill.mjs recover --scope project --project-dir <path>
```

Recovery uses a `pending-v1` journal to finish installing the staged preview. If preparation did not reach that state, the active skill stays in place. Leave locks, journals, and staged files in place for recovery; avoid blind stale-lock cleanup or reactivating a legacy backup.

## Browse saved turns in your own terminal

`/wash` explains how to select the exact saved session and run the installed launcher. The skill interaction itself is an ordinary Claude conversation. Do not paste transcripts, excerpts, or corrections into it. To keep preview local, run the launcher in a private terminal from the exact workspace where the session was saved:

```sh
WASH_SKILL="$HOME/.claude/skills/wash"
node "$WASH_SKILL/scripts/run.mjs" doctor
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID --page 2
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID --after MESSAGE_UUID --revision SHA256
```

- `doctor` reports the expected workspace session directory and whether it is available without selecting or reading a session. `--help` lists arguments; `--version` prints the helper version.
- `--session` requires the exact saved UUID. The helper does not select by recency, infer the active session, or search for a substitute. `preview --file "/path/to/chosen.jsonl"` can inspect an explicitly selected file if its recorded workspace still exists; it cannot select a session to launch.
- Each accepted user and assistant record must carry `version: "2.1.332"` and `entrypoint: "sdk-cli"`. Exactly one linked environment attachment must bind the same chain/session/workspace to Darwin. Missing, malformed, conflicting, ambiguous, or unsupported identity refuses before preview content is returned.
- Each page shows up to ten completed plain-text turns with cut IDs, retained/omitted counts, and nearby escaped excerpts. A selected cut uses the listed assistant message UUID and saved-byte SHA-256 revision. The revision detects a changed file; it is not approval.
- Tool turns, alternate branches, compaction, unsupported records, stale revisions, and ambiguous session/workspace identity get a refusal rather than a guessed cut.

The launcher ignores stdin, runs no Git query or model, and writes no Wash artifacts. A preview is saved-text inspection, not native-context verification. Check the workspace independently. If you continue in a new Claude conversation, write and paste your own handoff; Wash carries forward no saved prefix.

## Evidence boundary

`npm run smoke:skill` checks the packaged installed layout. `node scripts/smoke-claude-preview.mjs` checks the sanitized 2.1.332/`sdk-cli` fixture and negative profile cases. The optional `--live` mode is distinct exact-host evidence and is not implied by an offline fixture pass.

Candidate identity comes from `build/skill/wash/bundle.json` and `build/skill/wash/SHA256SUMS` after the last artifact-changing command. See [compatibility](compatibility.md) for the evidence taxonomy, [limitations](limitations.md) for product boundaries, and the [manual hardening workflow](hardening-workflow.md) for release handling.
