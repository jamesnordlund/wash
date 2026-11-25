# Test fixtures

Hand-built synthetic Claude Code sessions used by the `/wash` test suite. Each
`*.jsonl` fixture uses the real session envelope (`uuid`, `parentUuid`,
`sessionId`, `type`, `message`, `isSidechain`, tool_use/tool_result linkage). No
fixture is a copy of a real session; all content is invented.

| Fixture                                 | Intent / structural marker                                                                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user-correction.jsonl`                 | An assistant over-reach followed by an explicit user correction ("No, that's wrong…"). Feeds boundary-after-correction.                                                                      |
| `repeated-failed-loop.jsonl`            | Two `tool_result` records reporting the same build error → ≥2 tool pairs, a repeated failed loop.                                                                                            |
| `resolved-with-evidence.jsonl`          | Tests pass + user confirmation → resolution evidence (auto/closed mode). Also a no-heuristic-signal session for the clean-session PRE-gate.                                                  |
| `clean-trivial-removal.jsonl`           | A strong early user reset survives the min-prefix guard, but 52 records / 26 user turns make a one-turn late consensus cut less than 5% conversational impact.                               |
| `recovered-early-blip.jsonl`            | An early user correction followed by a passing test + user confirmation and sustained productive work → the early signal recovered, so latest-safe onset placement anchors no boundary.      |
| `late-sustained-degradation.jsonl`      | An early correction that recovers, then a genuinely later sustained failure cluster (repeated failed loop + apology) → onset anchors at the START of the latest cluster, not the early blip. |
| `unresolved.jsonl`                      | Investigation with no resolution → open mode.                                                                                                                                                |
| `sidechain.jsonl`                       | A `Task` tool spawns an `isSidechain:true` span → non-empty `sidechainSpans`.                                                                                                                |
| `unknown-type-in-prefix.jsonl`          | An unknown record `type` early → parser retains/classifies it; the publication adapter later abstains.                                                                                       |
| `unknown-type-in-modified-region.jsonl` | An unknown record `type` after the contamination onset (would land in the modified region) → drives the unknown-in-modified-region abort check.                                              |
| `post-contamination-compaction.jsonl`   | A `compact_boundary` record after a user correction → `compactionIndices` non-empty.                                                                                                         |
| `wash-invocation-tail.jsonl`            | A `/wash` user command + `local_command` system record at the tail → `washInvocationIndex` set, everything from it excluded.                                                                 |
| `ideal-illegal-boundary.jsonl`          | An assistant `tool_use` immediately followed by its `tool_result`; cutting between them is illegal → snap.                                                                                   |
| `crlf-utf8.jsonl`                       | CRLF line endings + multibyte UTF-8 (accents, CJK, emoji) → byte-exact `raw` retention.                                                                                                      |
| `export.txt`                            | Plain-text exported transcript with `User:`/`Assistant:` turns and a correction.                                                                                                             |
| `stdin.txt`                             | Plain-text transcript for the stdin path.                                                                                                                                                    |

`fixtures.test.ts` asserts each fixture parses without throwing and exhibits its
intended structural marker.
