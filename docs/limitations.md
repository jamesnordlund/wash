# Wash limitations

## Claude Code: saved text, not loaded context

The [Claude Code 2.1.332 preview](claude-code.md) reads a supported subset of the vendor's private JSONL format. It cannot tell you what the native loader would actually put in context, and it has no protected approval or publication path. A displayed cut identifies a boundary in saved text, not an approved plan or a native resume point. `doctor` reports a location; it doesn't test compatibility with the loader.

Only completed plain-text turns on a single supported linked chain are browsable. Preview refuses tool turns, alternate or ambiguous branches, detected compaction (a summary can carry omitted reasoning), and unsupported conversation records. Excerpts are escaped and may omit text. Counts are of linked records, not an estimate of effective context or tokens. Prompt annotations may be counted without being excerpted; unlinked metadata is not counted.

Missing or unreadable sources, stale revisions, invalid UTF-8 or JSONL, oversized files (over 16 MiB), and platforms without safe opening get an error, not a guessed source or cut. Read the diagnostic, check the exact saved workspace and UUID, or browse again after a source change. If that still fails, stop; don't edit the transcript or invoke an older publisher to work around the refusal.

## Pi: local preview, not native continuation

The [Pi 1.6.0/macOS preview](multi-harness.md#preview-an-active-saved-session) works with an idle terminal and an active saved branch. It can refuse an unsupported source, cut, or display. Excerpts are only snippets, and a retained compaction summary can still carry old reasoning. Wash checks supported prefixes and tool-pair closure; if an unsupported entry breaks the prefix, it does not offer cuts past that boundary.

Session-wide labels can originate outside the active or retained branch. The development candidate path refuses label-bearing sources rather than claiming it can isolate those labels; this is not a blanket ban on previewing a labeled session. Wash checks the text it displays, but cannot protect against Pi's earlier rendering of saved fields. The code-free draft view is for reading and editing, not a guarantee of byte-exact terminal rendering or a safe writer. If the source changes or the draft isn't what you intend, cancel or review again. There is no provider call, approval, write, or native resume handoff from Wash preview.

## Workspace observations are not recovery

Wash does not roll back project files, the Git index, or history. Both shipping previews leave **Git status unknown** and do not launch Git. Pi shows this separately from the correction. Git configuration checks alone do not enforce a no-write, no-exec, no-network boundary. The advisory does not establish what changed, what a discarded approach caused, or what was reverted. Check your workspace independently.

## No automatic suggestions in this distribution

The Pi draft is user-authored. No analyzer chooses the cut or injects claims or instructions. A source span can substantiate a quotation, not the truth of what was said. Suggestion code is development-only: historical fixtures and scripted tests are regression evidence, not model-quality evidence. The [held-out gate](../evaluation/README.md) still blocks distribution. Codex's separate [manual handoff](multi-harness.md#manual-codex-handoff) still uses the current Codex conversation and its model; it is not a Wash cut suggestion or native clone.

## Sensitive artifacts remain sensitive

The original session remains in native storage and may contain secrets. So can a retained prefix, corrective message, or any private preview displayed in your terminal. Private storage is not encryption or a defense against other processes with your access. Wash preview does not edit `.gitignore` or create a source backup. It does not migrate or remove historical audits, project-local artifacts, or older skill copies. Treat those separately; do not assume they are private or ignored.
