# Harness compatibility

| Harness     | Available from checkout                                                                                                | Direct Wash evidence                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | [Verified `/wash` skill](../README.md#install-the-claude-code-wash-skill)                                              | Claude Code 2.1.220 real resume canary on macOS/Node 22; see the recognition policy below.                                                              |
| Pi          | [Verified native `/wash` extension](multi-harness.md#build-and-install-pi-from-a-trusted-checkout); accepts 1.6.0 only | Installed cancel, audit rollback, and ordinary resume on Pi 1.6.0, arm64 macOS 26.7.3, Node 24.11.1. Linux and Windows Wash lifecycles were not tested. |
| Codex       | [Manual handoff only](multi-harness.md#manual-codex-handoff); no verified clone workflow                               | Installed mention and manual paste path exercised on 0.172.0 via `codex exec`; this is not a clone or a native picker test.                             |

Pi 1.6.0 [ships for macOS, Linux, and Windows](https://github.com/earendil-works/pi/releases/tag/v1.6.0), and upstream's [packaged smoke jobs](https://github.com/earendil-works/pi/actions/runs/44721892416) passed on all three. Pi uses the same [session loader](https://github.com/earendil-works/pi/blob/v1.6.0/packages/coding-agent/src/core/session-manager.ts) across platforms. That is upstream coverage, not proof of Wash's terminal, filesystem privacy, or hard-link behavior beyond the tested setup. See [Pi usage and limits](multi-harness.md#verification-and-remaining-limits). Additional Pi versions need their own installed verification.

## Claude Code recognition policy

Session surgery is enabled only when the source passes the full record-shape
recognizer. Claude Code's recorded version is retained as diagnostic metadata;
it is not itself a compatibility gate.

| Adapter        | Recognition policy     | Tested fixture                     | Real resume                                                                          |
| -------------- | ---------------------- | ---------------------------------- | ------------------------------------------------------------------------------------ |
| `claude-jsonl` | structural fingerprint | sanitized 2.1.220 contract fixture | passed locally on macOS/Node 22 on 2026-08-09; repeatable with `npm run canary:real` |

`/wash doctor` probes the newest local session and reports the detected
version plus structural compatibility. A successful doctor result is necessary,
not sufficient: the optional loader canary remains the vendor-authoritative test.
Versions other than 2.1.220 are structurally accepted when their records match,
but are reported as untested until a canary result is added. The checked-in
canary creates a genuine persisted session, washes it, verifies a
distinct disposable resume, publishes the reviewed target only afterward, and
removes the temporary project/session directory.

The local canary uses whatever authentication is already configured for the
installed `claude` command, including a Claude.ai Pro/Max login or another
supported provider. It does not specifically require `ANTHROPIC_API_KEY`.
Hosted runners do not inherit local Claude Code credentials and would require a
separately configured non-interactive provider credential.

Recording a new tested version requires:

1. a sanitized, version-labeled fixture;
2. adapter recognition and independent validator mutation coverage;
3. a successful real loader canary;
4. an updated compatibility matrix.

A schema-shape change requires corresponding recognizer, constructor, validator,
fixture, and canary updates rather than a version allowlist entry.
