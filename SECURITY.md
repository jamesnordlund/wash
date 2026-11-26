# Security policy

## Supported versions

Only the current `main` branch and the most recent tagged release receive security fixes. This pre-alpha project does not promise backports. Affected users should update or stop using Wash until a fix is available.

## Reporting

Please report suspected vulnerabilities privately through GitHub Security
Advisories for this repository. Do not attach private transcripts, credentials, model output, corrections, or Wash artifacts to a public issue.

Include a synthetic reproduction, affected Wash/Node/host versions and profile, and impact when possible. You should receive an acknowledgement within 7 days and a status update within 14 days. These are response targets, not a service-level agreement. Please allow time for a coordinated fix before public disclosure.

## Data and trust boundaries

Saved transcripts and review output may contain source code, paths, tool output and secrets. Claude Code 2.1.332 supports local read-only preview, not approval or native context readback. Run the launcher in a private terminal, not as an agent tool. The `/wash` skill interaction itself is an ordinary Claude conversation; don't put excerpts or corrections into it. The separate Codex handoff uses the user's configured host and model. Automatic suggestions are development-only.

Pi 1.6.0 on macOS is preview-only. Wash uses a private operator UI, does not invoke a provider, and writes no source, clone, or audit files in preview. That is not a guarantee about normal Pi behavior. Pi can render saved fields before Wash can establish a safe leading review surface; the plain-text Wash preview cannot sanitize what Pi has already displayed. Do not open untrusted transcripts for review. Keep the terminal, bundle, and session files out of agent control; this is not isolation from arbitrary same-user access or a compromised OS. There is no cleared approval or publication profile, and no resume command.

Preview does not modify workspace files, Git history, or `.gitignore`. It does not migrate or delete old worktree artifacts, audits, or skill copies. Historical Claude installations and `wash.backup-*` directories can still contain a legacy publisher. New forced-install backups go under `.claude/.wash-install/`, outside skill discovery. Do not run backed-up launchers; see [Claude upgrade guidance](docs/claude-code.md#install-the-wash-skill) for handling old copies.
