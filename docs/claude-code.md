# Wash for Claude Code

**Claude Code 2.1.332 is preview-only.** Wash can browse cut boundaries in a saved transcript. It has neither a protected approval action nor independent readback of the actual context Claude would load. It does not generate a correction, publish a clone, or give you a resume command.

## Install the `/wash` skill

Install, upgrade, and recover only on local macOS APFS with a working system `/usr/bin/python3` and an owned, safe canonical destination path free of untrusted ACL grants. The npm install command checks the selected destination before bundling or creating installer directories. Use Node.js 22+ and npm from a trusted checkout:

```sh
npm ci --ignore-scripts
npm run install:skill
```

The checksummed bundle is built at `build/skill/wash/` and installed at `~/.claude/skills/wash/` by default. For a project-only install:

```sh
npm run install:skill -- --scope project --project-dir /path/to/project
```

The installer prints the installed path. It refuses to replace an existing installation unless you pass `--force`; replacement retains the previous skill under `.claude/.wash-install/` in the selected scope, outside `skills/` discovery. This is an **installer backup**, not a transcript backup. It is not a selectable skill or a supported launcher.

Previously installed personal or project copies can still contain a legacy publisher. The installer warns about historical `wash.backup-*` entries under the selected `skills/` directory; do not rely on Claude ignoring them. Check both scopes and manually move old copies outside skill discovery or remove them before relying on the updated skill. Wash does not use backups to discover a skill or session, or automatically migrate or secure old copies. Do not run a legacy launcher.

## Recover an interrupted install

Run the matching command from the checkout, using the same scope and, for a project install, the same project directory:

```sh
node scripts/install-skill.mjs recover --scope personal
node scripts/install-skill.mjs recover --scope project --project-dir <path>
```

Replace `<path>` with the original project path. Recovery uses the journal in `pending-v1` to finish installing the staged preview. If staging was interrupted before the preparation reached `pending-v1`, the active skill stays in place. Recovery reports the retained preparation under `.claude/.wash-install/`, outside skill discovery, and you can retry the install. Leave locks, journals, and staged files in place for recovery. Avoid blind stale-lock cleanup or reactivating a legacy backup.

## Browse saved turns in your own terminal

`/wash` in Claude Code explains how to select the exact saved session and run the installed launcher. The skill interaction itself is an ordinary Claude conversation. Don't paste transcripts, excerpts, or corrections into it. To keep preview local, run the launcher yourself in a private terminal from the **exact workspace** the session was saved in, not a guessed Git root. Use the actual installed path and replace placeholders locally:

```sh
WASH_SKILL="$HOME/.claude/skills/wash"
node "$WASH_SKILL/scripts/run.mjs" doctor
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID --page 2
node "$WASH_SKILL/scripts/run.mjs" preview --session SESSION_UUID --after MESSAGE_UUID --revision SHA256
```

- `doctor` reports the expected workspace session directory and whether it is available, without selecting or reading a session. `--help` lists arguments; `--version` prints the helper version.
- `--session` requires the exact saved UUID. The helper looks in `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`) under the encoded workspace directory. It does not select by recency, infer the active session, or search for a substitute. If the workspace layout isn't recognized, `preview --file "/path/to/chosen.jsonl"` can inspect that explicitly selected file if its recorded workspace still exists. It cannot select a session to launch.
- Each page shows up to ten completed plain-text turns, with cut IDs, retained and omitted record counts, and nearby excerpts. Output includes the source, recorded workspace, session, leaf and saved-byte revision. To inspect a particular cut, use the listed assistant message UUID and SHA-256 revision together, without `--page`. If the source changed, browse it again. The revision is not approval.
- Excerpts are escaped and may be shortened; they are untrusted text, not verified facts or instructions. The browser only handles a single supported linked chain. Tool turns, alternate branches, compaction, and unsupported conversation records get a refusal rather than a guessed cut. See [limitations](limitations.md) for other error cases.

The launcher ignores stdin, runs no Git query or model, and writes no Wash artifacts. Legacy flags and approval answers do not enable publication. A preview is saved-text inspection, not verification of native context. Check the workspace independently. If you choose to continue in a new Claude conversation, write your own handoff locally and paste it yourself; the saved prefix is not carried forward by Wash. Opening that conversation uses your normal Claude setup.

On macOS, the launcher passed acceptance against a synthetic session created by two actual Claude Code 2.1.332 CLI print turns with tools disabled. See [compatibility](compatibility.md) for the test boundaries and [the maintainer workflow](hardening-workflow.md) for smoke commands.
