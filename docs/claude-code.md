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

The launcher ignores stdin, runs no Git query or model, and neither modifies the saved session nor writes Wash artifacts. A preview is saved-text inspection, not native-context verification. Check the workspace independently. If you continue in a new Claude conversation, write and paste your own handoff; Wash carries forward no saved prefix.

## Supported saved request metadata

When saved API request metadata is present, Wash validates it without treating it as extra turns or reconstructing the request. The supported `api-request` record requires these settings and shapes:

- `params.output_config` contains only `effort`, set to `"high"` or `"medium"`. The assistant record's optional **top-level** `effort` accepts the same values and is checked separately.
- `params.max_tokens` is required and must be a positive safe integer (a JSON number from 1 through `9007199254740991`, not a numeric string).
- `params.model` must be `"claude-sonnet-4-6"`. `params.betas` must contain exactly these entries in this order:
  1. `claude-code-20250219`
  2. `interleaved-thinking-2025-05-14`
  3. `context-management-2025-06-27`
  4. `thinking-token-count-2026-05-13`
  5. `effort-2025-11-24`
- `params.thinking` must be exactly `{"type":"adaptive","display":"omitted"}`. `"omitted"` is the display setting; the `thinking` object itself is required.
- `params.context_management` must be exactly `{"edits":[{"type":"clear_thinking_20251015","keep":"all"}]}`.
- `cacheControl` must contain exactly three entries. Each has only `path` and `value`, with `value` exactly `{"type":"ephemeral"}`. The paths, in order, are `["system", 0]`, `["system", 1]`, and `["messages", last, "content", n]`. Here `last` is `tail.length - 1` (the last saved request message index) and `n` is a nonnegative safe integer content-block index.

These settings do not relax the other record checks: request fields are allowlisted, request blobs contain plain text, request shapes have an empty `tools` array, and each request must have `thread: {"type":"none"}` and a nonempty `tail` of SHA-256 hashes.

## When preview refuses

Unsupported metadata, tool turns, alternate branches, compaction, ambiguous session/workspace identity, and stale revisions cause a refusal rather than a guessed cut. `preview` exits with status `1`, leaves stdout empty (no cuts or excerpts), and prints one bounded reason to stderr. Record-specific reasons use a 1-based record number and a fixed field or category, for example `wash: record 13: unsupported params.max_tokens`. Diagnostics do not echo supplied keys or values. File-wide refusals can omit the record number, for example `wash: source revision changed; browse again`.

## Evidence boundary

`npm run smoke:skill` checks the packaged installed layout. Offline, `node scripts/smoke-claude-preview.mjs` checks the sanitized 2.1.332/`sdk-cli` fixture and negative profile cases. The packaged preview returned the same ordered cut IDs and retained/omitted counts (9/3 and 12/0) for the baseline, the fixture with both effort fields changed to `medium`, and the separate fixture with only `max_tokens` set to `16000`. Each input used its own saved-byte revision. These results cover saved-text preview only. The optional `--live` mode is distinct exact-host evidence and is not implied by an offline fixture pass.

**Claude bundle provenance.** Before compilation and again immediately before promoting the staged bundle to `build/skill/wash/`, the builder verifies the full `HEAD` commit ID and samples the raw bytes of `git status --porcelain=v1 --untracked-files=all -z`. It refuses promotion if either Git query fails, `HEAD` cannot be verified, or the commit ID or status bytes differ, even if both samples are dirty.

When both samples match, `bundle.json` records the commit as `source_commit` and sets `source_dirty` to `false` only if the status output is empty. A stable dirty bundle is for development only; use a clean, isolated checkout for release candidates. Matching snapshots do not lock the checkout or prove that no transient edits occurred or that files with unchanged Git status kept the same contents. This is a build-time check, not exact-host evidence.

Candidate identity comes from `build/skill/wash/bundle.json` and `build/skill/wash/SHA256SUMS` after the last artifact-changing command. See [compatibility](compatibility.md) for the evidence taxonomy, [limitations](limitations.md) for product boundaries, and the [manual hardening workflow](hardening-workflow.md) for release handling.
