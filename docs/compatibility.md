# Compatibility and evidence

The root and Pi packages form one unreleased `0.3.0` candidate. Build from the same checkout. The Pi extension requires Pi 1.10.0. The Codex command now requires exactly Codex 0.179.0 for [goal deferral](multi-harness.md#codex-native-resume). The Claude version below is a target, not an executable version check.

## What was exercised

These were isolated macOS arm64 checks with synthetic sessions, not verification of final candidate bytes or other platforms and accounts. The scenario keeps A/B (including a tool pair in B), drops C and later discussion, submits multiline D, then continues with E.

- **Pi 1.10.0 (Node 24.11.1):** In a real terminal via Pi's public `main()`, `/wash` kept B after an edit and compaction. D arrived automatically once and E completed in the same session. Independent reopen confirmed the retained non-label IDs and context, paired tools in B, no C or discussion, exact D and completed E. The source and workspace were unchanged. This preceded a recovery fix. Subsequent smoke and storage checks used real Pi storage but simulated UI and callbacks. A conflicting replacement header yielded picker guidance and no send.
- **Codex 0.179.0 (Node 24.11.1):** With an active goal set after B, the built command reached review, confirmation and a distinct **provisional** ID. Cleanup failed with `EPERM`, obscuring the cause of the stop. No loopback POST was observed after setup. Clean shutdown, independent child readback, goal isolation, D/E and approvals weren't established. This preceded a fix for conflicting notifications.
- **Claude Code 2.1.358 / Agent SDK 0.3.358 (Node 22.24.0):** The isolated SDK aborted at startup before the structural check reached Wash. Earlier interactive startup hit `ENOTFOUND` and wasn't retried. Automatic submission, exact interactive text, authentication, subscription use and billing remain unverified.

## Earlier feasibility checks

These observations predate the revised Wash paths. Neither these checks nor results from the earlier Wash implementation establish end-to-end delivery through the revised CLIs.

- **Native Codex:** After clean App Server shutdown, the complete sandboxed interactive CLI submitted option-leading multiline Unicode D once without Enter. Declining the native approval left D saved but interrupted. E completed on a separate prompt-free reopen, not in the same session. The terminal hung up (`SIGHUP`) after displaying E; independent history showed A/B/D/E. A secondary loopback POST remains unexplained.
- **Separate Codex App Server checks:** A deferred fork copied an active goal set after the cut. Clearing only the child and reading back `goal: null` left the source goal intact. No work on the old goal was observed before D or through D/E after a fresh start.
- **Claude SDK:** Forking again through B retained A/B despite a partial tool batch in C. Earlier Wash checks used a stand-in for interactive arguments and a separate native print run for D/E. Neither demonstrates interactive submission.

## Keep evidence separate

- Regression tests cover the tested code paths. The portable smoke checks the emitted inventory and offline CLI refusals. The isolated Pi smoke uses a real session manager with simulated UI and host callbacks, not a live session switch.
- Native evidence covers only the observed host, version, profile and path. A launch, stream event or successful exit doesn't establish saved context. Synthetic [fixture evaluation](../evaluation/README.md) isn't native or model-quality evidence. Suggestions remain `blocked-no-held-out-evidence`.
- A change range identifies source, and file digests identify bytes. Neither establishes behavior. Dependency audits are time-specific. Hosted CI and CodeQL are separate exact-commit results, not local artifact checks or readiness approval.

Record passes, failures, blocked, unavailable, stale and unrun checks separately. Missing, canceled, wrong-commit, altered, privacy-unsafe or unverifiable evidence cannot count as a pass. See the [manual workflow](hardening-workflow.md).
