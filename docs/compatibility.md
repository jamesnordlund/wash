# Claude Code compatibility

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
