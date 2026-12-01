# Wash limitations

## Claude Code: exact saved-text profile, not loaded context

The [Claude preview](claude-code.md) supports Claude Code `2.1.332` on macOS only when accepted user and assistant records carry `entrypoint: "sdk-cli"` and a linked environment attachment establishes Darwin and the same saved chain/session/workspace. It reads a supported subset of the vendor's private JSONL format. It cannot determine what the native loader would place in context and has no protected approval or publication path.

Only completed plain-text turns on one supported linked chain are browsable. Tool turns, alternate or ambiguous branches, compaction, unsupported records, missing/conflicting profile fields, stale revisions, and unsupported sources refuse rather than produce a guessed cut. Excerpts are escaped and may be shortened. A displayed cut and SHA-256 revision identify saved bytes; they are not an approved plan or native resume point.

## Pi: exact restricted preview, not native continuation

The [Pi preview](multi-harness.md#launch-the-exact-supported-pi-profile) supports exact Pi `1.6.0` on macOS in the documented local offline fullscreen TUI profile. The full flag set, canonical package/CLI/extension provenance, explicit session and absolute session directory, exact workspace, TTY streams, settings, idle state, zero active tools, and minimum terminal dimensions must remain detectable. Unsupported or abbreviated launches refuse before Wash reads the saved-session source.

The review UI can still refuse an unsupported source, cut, stale source, or display size. Excerpts are snippets, and retained compaction summaries can carry old reasoning. The code-free draft view is for reading and editing, not a guarantee of byte-exact terminal rendering or a safe writer.

Pi itself may render saved fields before the extension can validate the source or establish a safe leading review surface. Wash cannot retroactively protect that rendering. Native publication therefore remains held and the shipping Pi artifact omits the publication writer. Wash preview makes no provider request and writes no session, audit, clone, correction, or workspace content, but unrelated host behavior remains outside that guarantee.

## Codex: manual draft, mechanics-only evidence

The [Codex handoff](multi-harness.md#manual-codex-handoff) uses the current Codex conversation and its ordinary model to draft text for the user to review. The plugin does not create, switch, fork, publish, archive, or resume a chat. The user manually pastes the approved draft into a fresh chat.

The Codex `0.172.0` loopback smoke uses a canned provider response and provides mechanics-only evidence. It does not establish named-model behavior, grounding, prompt adherence, native continuation, or suggestion quality. The three grounding rubrics are prospective and not executed; see the [evaluation workstream](../evaluation/README.md).

## Workspace observations are not recovery

Wash does not roll back project files, the Git index, or history. Both shipping previews leave Git status unknown and do not launch Git. Check the workspace independently. An advisory cannot establish what changed, what an abandoned approach caused, or what was reverted.

## No automatic suggestions in this distribution

The Pi correction is user-authored. The Claude and Pi shipping artifacts contain no automatic cut selector, suggestion/model provider integration, suggestion evaluator, or generated draft injector. Historical fixtures and scripted tests are regression evidence, not model-quality evidence. The held-out gate remains exactly `blocked-no-held-out-evidence`; missing, stale, unavailable, or failed quality evidence cannot clear it.

The Codex manual handoff is separate from Wash suggestions. Its prompt instructions are not a security sandbox over the host's normal permissions, and its loopback smoke is not held-out suggestion evidence.

## Sensitive artifacts remain sensitive

The original session remains in native storage and may contain secrets. So can retained text, corrections, previews, installer backups, historical audits, and old skill copies. Private storage is not encryption or protection from other processes with the same access. Wash does not automatically migrate, remove, or trust historical artifacts. Never use personal sessions or private transcripts as release evidence.
