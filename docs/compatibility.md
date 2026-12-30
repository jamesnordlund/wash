# Compatibility and evidence

The root and Pi packages form one unreleased `0.3.0` candidate. Build from the same checkout. Pi enforces its exact version; the CLI targets the versions below, not every executable with the right name. These observations are from disposable macOS arm64 terminals with Node 24.11.1 and synthetic sessions, not results for other platforms, accounts or a clean candidate matrix.

## What was exercised

In the original checks, the source contained A, B (including a tool interaction), C and later discussion. The user kept B and wrote multiline D. A separate native read checked the fork; E was a follow-up. The originals, workspace and Git were unchanged in these checks. The agents used isolated test providers; normal tools can change files.

- **Pi 1.10.0:** Real interactive `/wash` switched sessions. Independent reopen found intact A/B, no C or discussion, exact D once. Ordinary `pi --session` with a custom session directory continued with E. Checks covered a cut before compaction, the visible observation warning, cancellation, veto and intercepted input. An injected failure interrupted the switch and exited Pi. With a known target, Pi printed the recovery command on exit. An independent reopen found A/B with no D.
- **Codex 0.179.0:** The built command used the actual App Server. A fresh server saw A/B and exact D once, without C or discussion, and continued with E. Checks covered five pages of history, a cut before a standalone compaction and approval cancellation. D persisted even after a failed reply, an interrupted reply and a Ctrl-C with initially unknown status. A fresh App Server resume retained `user` routing instead of `auto_review` and the tested read-only, no-network limits. Workspace-write and file, permission and unsupported-request handling have unit evidence only. **Ordinary `codex resume` and routing there are unverified:** the isolated interactive CLI lacked a complete local package. A separate noninteractive attempt was blocked by workspace trust.
- **Claude Code 2.1.358 / Agent SDK 0.3.358:** The built terminal review made a real SDK fork. Independent SDK read found A/B including the tool pair and split answer, no C, discussion or D. A stand-in executable captured the intended interactive arguments once with the terminal restored. Only a separate native **print-mode** run after confirming D was absent demonstrated literal option-leading multiline D once and continuation with E. Interactive startup was blocked in isolation. Auto-submission, exact interactive text, subscription use and billing remain unproved.

Separate terminal (PTY) checks stopped the source at C:

- **Codex:** With C interrupted or failed, Wash offered A and B. In both cases a fresh App Server read found A/B with B's tool interaction, then exact D once, without C.
- **Claude:** The native print CLI generated four cases: C interrupted by SIGINT outside tool use, HTTP 400, `stop_sequence`, and refusal → opaque system row → failed fallback. Each review offered only A and B. The SDK reopened each fork with just A/B. A stand-in executable captured `--resume ID -- D` once as separate literal arguments. These checks did not test interactive delivery. Image-block eligibility has unit tests only: the print-mode `@file` check showed filename text in SDK history, not an image block.

## Keep evidence separate

- Regression tests cover the tested code paths. The portable smoke checks the emitted inventory and offline CLI refusals. The isolated Pi smoke uses a real session manager with simulated UI and host callbacks, not a live session switch.
- Native evidence covers only the observed host, version, profile and path. A launch, stream event or successful exit doesn't establish saved context. Synthetic [fixture evaluation](../evaluation/README.md) isn't native or model-quality evidence. Suggestions remain `blocked-no-held-out-evidence`.
- A change range identifies source, and file digests identify bytes. Neither establishes behavior. Dependency audits are time-specific. Hosted CI and CodeQL are separate exact-commit results, not local artifact checks or readiness approval.

Record passes, failures, blocked, unavailable, stale and unrun checks separately. Missing, canceled, wrong-commit, altered, privacy-unsafe or unverifiable evidence cannot count as a pass. See the [manual workflow](hardening-workflow.md).
