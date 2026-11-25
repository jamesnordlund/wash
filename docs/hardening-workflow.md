# Hardening and release workflow

This project distributes a checksummed Claude Code skill, not an npm package. Hardening changes should remain reviewable, repeatable, and separate from empirical accuracy claims.

## Every change

1. Work in a focused branch and classify the risk: runtime safety, private session compatibility, boundary behavior, artifact/distribution, evaluation, or documentation only.
2. Add a synthetic regression test. Changes that can affect publication must also test the failure-before-publication path.
3. Run `npm run verify` on Node 22 or 24. CI repeats the full suite on both Node lines across Linux, macOS, and Windows.
4. Review changes to the CLI snapshot, manifest schema, skill allowlist/checksums, evaluation schemas/gates, and compatibility matrix as explicit contract changes.
5. Update `[Unreleased]` for user-visible behavior. Never weaken a gate merely to make CI pass without documenting and reviewing the new risk.

## Dependency and automation updates

Dependabot opens weekly grouped npm updates and GitHub Actions updates. Keep npm tools exactly versioned and commit `package-lock.json`. GitHub Actions stay pinned to full commit SHAs; verify that each proposed SHA belongs to the annotated upstream release before merging. Run `npm audit --audit-level=high` and review lockfile install-script changes even when the audit is clean.

CodeQL runs on `main`, pull requests, and weekly. Treat analyzer findings and secret exposures as security work; do not move private transcript material into an issue to reproduce them.

## Session-format or Claude Code changes

1. Add a sanitized, version-labeled compatibility fixture.
2. Update recognizer, constructor, validator, and mutation coverage together.
3. Run `/wash doctor` against the new version.
4. With explicit authorization for account usage, run `npm run canary:real` and record the result in `docs/compatibility.md` and the compatibility matrix.
5. If the real loader disagrees with local validation, fail closed and do not claim support.

## Evaluation changes

Fixture evaluation is a regression gate only. Changes to heuristics, prompts, or boundary calibration require a frozen private held-out run following `evaluation/labeling-guide.md`. Define or change beta-readiness thresholds only in a separately reviewed versioned gate file after blind labels, disagreement adjudication, slices, and uncertainty are available.

## Skill release

1. Start from a clean, reviewed commit and run `npm ci --ignore-scripts`.
2. Run `npm run verify` and the skill validator.
3. Run `npm run bundle`; inspect `build/skill/wash/bundle.json`, the included manifest schema, and `SHA256SUMS`.
4. Install the artifact into a disposable project and confirm `doctor`, `--help`, and `--version`. `npm run smoke:skill` covers the non-destructive installed-layout checks.
5. Tag the source commit and distribute the exact `build/skill/wash` directory (or a lossless archive of it). Do not rebuild after tagging without changing the tag/version.

## Repository settings checklist

These controls live in GitHub settings and cannot be guaranteed by files in the repository:

- Require pull requests, CODEOWNER review, CI, and CodeQL before merging to `main`.
- Block force pushes and branch deletion on `main`; require conversation resolution.
- Enable private vulnerability reporting, Dependabot alerts/security updates, secret scanning, and push protection where the repository plan supports them.
- Restrict Actions to trusted publishers and require SHA pinning.
- Protect release tags and periodically audit collaborators, deploy keys, webhooks, Actions secrets, and dormant branches.

Review this checklist quarterly and after any repository ownership or GitHub plan change.
