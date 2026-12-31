# Compatibility and evidence

The root package, Pi extension and Wash's Codex `clientInfo` share the unreleased version `0.3.1`. Build from the same checkout.

Wash accepts stable Pi `>=1.10.0 <2.0.0` and Codex `>=0.179.0 <0.180.0` (limited by [experimental goal deferral](multi-harness.md#codex-native-resume)). Both require three decimal components without leading zeros or suffixes. These ranges describe version checks, not native test coverage. The Claude version below is a target, not an executable version check.

## What was exercised

For `0.3.1`, synthetic tests passed with mocked versions including Pi 1.11.0 and Codex 0.179.10. An isolated Pi 1.11.0 SDK/TUI smoke passed on macOS arm64 (Node 24.11.1, npm 10.9.8). It verified the saved cut and correction, not interactive delivery.

The earlier checks below used synthetic sessions on macOS arm64 in isolation. They didn't verify final candidate bytes or other platforms and accounts. The scenario keeps A/B (including a tool pair in B), drops C and later discussion, submits multiline D, then continues with E.

- **Pi 1.10.0 (Node 24.11.1):** In a real terminal via Pi's public `main()`, `/wash` kept B after an edit and compaction. D arrived automatically once and E completed in the same session. Independent reopen confirmed the retained non-label IDs and context, paired tools in B, no C or discussion, exact D and completed E. The source and workspace were unchanged. This preceded a recovery fix. Subsequent smoke and storage checks used real Pi storage but simulated UI and callbacks. A conflicting replacement header yielded picker guidance and no send.
- **Codex 0.179.0 (Node 24.11.1):** In one local loopback run, Wash showed the correct B/C boundary and exact D. After one raw Ctrl-F byte, Codex with `--no-daemon` automatically submitted multiline Unicode D once, preserving the leading dash, whitespace and final newline. D and interactive E completed in the same terminal. Independent native readback confirmed a distinct, goal-free fork with the correct parent and workspace and only A/B/D/E. B's image call and result reached the provider. No inherited objective appeared through E. The source, its active post-cut goal and the non-Git workspace were unchanged. One unexplained provider request between D and E included a D marker, not the exact user input or another turn. This run didn't test approvals or GUI shortcuts.
- **Claude Code 2.1.358 / Agent SDK 0.3.358 (Node 22.24.0):** The isolated SDK aborted at startup before the structural check reached Wash. Earlier interactive startup hit `ENOTFOUND` and wasn't retried. Automatic submission, exact interactive text, authentication, subscription use and billing remain unverified.

## Earlier feasibility checks

These earlier checks don't establish delivery through the current CLI paths.

- **Earlier Wash Codex runs:** One stopped at a provisional ID; cleanup failed with `EPERM`, obscuring the cause. Another confirmed a goal-free A/B fork and unchanged source goal, but default resume failed invoking `ps` under isolation before D. This doesn't establish a general failure of default resume.
- **Native Codex without Wash:** Model and provider overrides (`-c`) indirectly selected in-process mode. After clean App Server shutdown, Codex submitted option-leading multiline Unicode D once without Enter. Declining the native approval left D saved but interrupted. E completed on a separate prompt-free reopen, not in the same session. The terminal hung up (`SIGHUP`) after displaying E; independent history showed A/B/D/E. A secondary loopback POST remains unexplained.
- **Separate Codex App Server checks:** A deferred fork copied an active goal set after the cut. Clearing only the child and reading back `goal: null` left the source goal intact. No work on the old goal was observed before D or through D/E after a fresh start.
- **Claude SDK:** Forking again through B retained A/B despite a partial tool batch in C. Earlier Wash checks used a stand-in for interactive arguments and a separate native print run for D/E. Neither demonstrates interactive submission.

## Keep evidence separate

- Regression tests cover the tested code paths. The portable smoke checks the emitted inventory and offline CLI refusals. The isolated Pi smoke uses a real session manager with simulated UI and host callbacks, not a live session switch.
- Native evidence covers only the observed host, version, profile and path. A launch, stream event or successful exit doesn't establish saved context. Synthetic [fixture evaluation](../evaluation/README.md) isn't native or model-quality evidence. Suggestions remain `blocked-no-held-out-evidence`.
- A change range identifies source, and file digests identify bytes. Neither establishes behavior. Dependency audits are time-specific. Hosted CI and CodeQL are separate exact-commit results, not local artifact checks or readiness approval.

Record passes, failures, blocked, unavailable, stale and unrun checks separately. Missing, canceled, wrong-commit, altered, privacy-unsafe or unverifiable evidence cannot count as a pass. See the [manual workflow](hardening-workflow.md).
