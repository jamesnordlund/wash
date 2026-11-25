# Security policy

## Supported versions

Only the current `main` branch and the most recent tagged release receive security fixes. This pre-alpha project does not promise backports. Affected users should update or stop using Wash until a fix is available.

## Reporting

Please report suspected vulnerabilities privately through GitHub Security
Advisories for this repository. Do not attach private Claude Code transcripts,
credentials, model output, or unredacted Wash manifests to a public issue.

Include a synthetic reproduction, affected Wash/Node/Claude Code versions, and impact when possible. You should receive an acknowledgement within 7 days and a status update within 14 days. These are response targets, not a service-level agreement. Please allow time for a coordinated fix before public disclosure.

## Data and trust boundaries

Wash reads local Claude Code transcripts that may contain source code, tool
output, paths, and secrets. The model analyzer receives redacted transcript
snippets through a separate Claude Code process. That process runs in safe mode,
with no tools, MCP servers, slash commands, Chrome integration, project working
directory, or session persistence.

Generated session candidates remain in a private staging directory until local
schema, graph, tool-pair, claim-provenance, source-integrity, and manifest-integrity checks pass.
The source session is never intentionally modified. Provenance is stored in an
external manifest rather than inserted into Claude Code's private JSONL format.
Temporary snapshots are disposed on every exit. Backups are created only after
validation, retracted with failed clones, and sensitive artifacts request
owner-only POSIX modes where supported. Windows instead applies inherited ACLs;
use account-restricted project and Claude session directories there. Wash adds
`.claude/washes/` and any selected in-project manifest directory to `.gitignore`
before writing them; outside output paths are refused.

Because Claude Code's session schema is private and version-dependent, session
surgery remains experimental. Review is mandatory for every boundary. Wash
requires a recognized structural fingerprint rather than a declared Claude Code
version; structurally compatible versions without a recorded real canary remain
marked untested. `--resume-smoke-test` verifies the resumed session id and exact
corrective user message when you accept the usage cost of a real loader canary.
