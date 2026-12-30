# Test fixtures

These are invented Claude-shaped sessions and text exports for offline parser, analyzer and [evaluation](../../evaluation/README.md) regressions. They aren't live transcripts or evidence of current host compatibility. [Fixture tests](fixtures.test.ts) check parsing and structural markers.

- `user-correction`, `repeated-failed-loop`, `resolved-with-evidence` and `unresolved` distinguish user resets, repeated tool failures and resolution signals.
- `clean-trivial-removal`, `recovered-early-blip` and `late-sustained-degradation` contrast small tails, early recovery and later failure clusters.
- `sidechain`, `ideal-illegal-boundary` and `post-contamination-compaction` cover side branches, tool/result adjacency and compaction.
- The two `unknown-type-*` fixtures place unfamiliar records at different points. `wash-invocation-tail` and `wash-at-index-0` contain historical command records.
- `crlf-utf8.jsonl` exercises byte preservation. `export.txt` and `stdin.txt` exercise text parsing, not CLI inputs.
