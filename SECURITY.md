# Security policy

## Supported versions

Only the current `main` branch and the most recent tagged release receive security fixes. This pre-alpha project does not promise backports. Affected users should update or stop using Wash until a fix is available.

## Reporting

Please report suspected vulnerabilities privately through GitHub Security
Advisories for this repository. Do not attach private transcripts, credentials, model output, corrections, or Wash artifacts to a public issue.

Include a synthetic reproduction, affected Wash/Node/host versions and profile, and impact when possible. You should receive an acknowledgement within 7 days and a status update within 14 days. These are response targets, not a service-level agreement. Please allow time for a coordinated fix before public disclosure.

## Data and trust boundaries

Session IDs, paths, source, prompts, corrections, tool output, terminal logs and old artifacts can all be sensitive. Use trusted software and sessions in a private terminal, not an agent tool. Follow the [setup requirements](README.md#build-first). Wash checks native state locations, but can't secure redirected storage, a changing PATH or profile, same-user access or a compromised host. Pi can render saved content before Wash runs.

Review stays local. There's no Wash telemetry, automatic suggestion or independent transcript service. After confirmation, native hosts persist forks and can send context to providers, run hooks or tools and change files. Existing authentication, environment and permissions matter. Claude receives the correction in process arguments readable by other processes. Codex runs before resume; refusing approval requests doesn't block actions already permitted. See [recovery limits](docs/limitations.md).

## Old installations

Disable prior personal and project Claude skills, Pi extensions and the Codex handoff plugin separately. Check for historical `wash.backup-*` copies in skill discovery. Old launchers can still publish sessions; don't run them or reactivate backups. Wash doesn't migrate, secure or remove old copies, installer backups, manifests or audits. Protect them like the original sessions.
