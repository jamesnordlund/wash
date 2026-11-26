# Hardening and release workflow

Wash distributes a checksummed Claude Code preview skill and a Pi extension from a trusted checkout, not an npm package. The Codex handoff is a separate plugin. Keep repository regression checks, installed capability proof, and suggestion-quality evidence separate.

## Every change

1. Work in a focused branch and classify the risk: runtime safety, private session compatibility, boundary behavior, artifact/distribution, evaluation, or documentation only.
2. Add synthetic regression coverage for behavior changes. Changes to the preview boundary must also test that publication stays disabled.
3. Run `npm run verify` on Node 22 or 24. CI covers both Node lines on Linux, macOS, and Windows; that matrix does not prove installed host support.
4. Review changes to the CLI, audit schema, bundle allowlists/checksums, evaluation schemas/gates, and compatibility matrix as explicit contract changes.
5. Update `[Unreleased]` for user-visible behavior. Never weaken a gate merely to make CI pass without documenting and reviewing the new risk.

## Dependency and automation updates

Dependabot opens weekly grouped npm updates and GitHub Actions updates. Keep npm tools exactly versioned and commit `package-lock.json`. GitHub Actions stay pinned to full commit SHAs; verify that each proposed SHA belongs to the annotated upstream release before merging. Run `npm audit --audit-level=high` and review lockfile install-script changes even when the audit is clean.

CodeQL runs on `main`, pull requests, and weekly. Treat analyzer findings and secret exposures as security work; do not move private transcript material into an issue to reproduce them.

## Preview and native acceptance

- For Claude format changes, add a sanitized, version-labeled fixture for recognized plain-text turns and refusal of ambiguous, unsupported, or stale sources. Run `npm run smoke:skill` to check the packaged launcher in an installed layout outside the checkout: inspect the allowlist and checksums, exercise exact UUID selection against a newer decoy, browse cuts, check legacy and pipe rejection, and compare files for unexpected writes. This is not host verification. Record skill activation separately from launcher checks, using a disposable project and a sandboxed loopback provider. Claude 2.1.332 has no approval, native context readback, or resume handoff.
- After `npm run bundle`, run `node scripts/smoke-claude-preview.mjs` for the offline fixture. For the optional macOS host smoke, run `CLAUDE_BIN=/absolute/path/to/claude node scripts/smoke-claude-preview.mjs --live` with Claude Code 2.1.332. The live check uses sandboxed canned loopback and two tools-disabled CLI print turns, resuming the synthetic session on the second turn, then checks the launcher against the saved transcript.
- For Pi, run `node scripts/smoke-pi.mjs <installed Pi 1.6.0 package directory>` on macOS to check the built extension in a disposable native terminal. Check the active source and legal cuts, full multiline review, the explicit manual copy view, the separate workspace advisory, and refusal when the terminal cannot show the plan. The smoke enables `PI_PROGRAM_STATUS=1` and decodes real OSC 7501 frames; the synthetic source excerpt and correction must not appear there. It presses Ctrl+G with a draft in memory and checks that neither the synthetic editor sentinel nor Pi's temporary prompt path is triggered. Check the production hold: no approval, clone, audit, or resume instruction, and no provider request during manual preview. A separate scripted model-only probe is not ordinary manual preview.
- Treat synthetic candidate tests as development only. Even when readback and resume work on fixtures, Pi 1.6.0 can render saved fields before Wash can establish a safe leading review surface. Keep the release hold in place. Any future publication proposal needs independent security review of that surface, human approval of the exact plan, same-candidate readback and native resume, and failure, privacy, and cleanup evidence for the exact proposed profile.
- Record what was exercised against the exact artifact and profile in [compatibility](compatibility.md). Use synthetic data and local or loopback checks; do not use personal sessions or make authenticated host calls part of default CI.

## Evaluation changes

Fixture evaluation is a regression gate only. Automatic suggestions are development-only; missing held-out evidence blocks distribution. Any future opt-in distribution needs a separately reviewed, preregistered gate and frozen held-out data. Evaluate the production selection and draft path, after native snapping, including early/late errors, clean false positives/negatives, coverage and abstention, inspected and unsupported claims, reviewer edits, native resume, latency, and cost. Report denominators and unavailable measurements explicitly; zero inspected claims is not evidence of grounding. A future default-on decision would be separate.

## Artifact release

1. Start from a clean, reviewed commit and run `npm ci --ignore-scripts` and `npm run verify`.
2. Run `npm run bundle`; inspect `build/skill/wash/bundle.json`, the preview-only runtime allowlist, and `SHA256SUMS`. Confirm no legacy publisher, finalizer, or analyzer ships in the preview bundle.
3. Run `npm run bundle:pi` to produce `build/pi/`. Claude bundling, installation, and verification preserve that directory. Inspect the distributed extension and runtime allowlist. Check that the installed command remains preview-only and exposes neither suggestions nor a Wash model tool. A development audit schema or writer in the runtime does not clear publication.
4. After acceptance and release review, tag the source and distribute the exact reviewed artifacts. Do not rebuild after tagging without changing the tag/version.

Run `npm run clean` when you want to remove all generated outputs under `dist/` and `build/`.

## Repository settings checklist

These controls live in GitHub settings and cannot be guaranteed by files in the repository:

- Require pull requests, CODEOWNER review, CI, and CodeQL before merging to `main`.
- Block force pushes and branch deletion on `main`; require conversation resolution.
- Enable private vulnerability reporting, Dependabot alerts/security updates, secret scanning, and push protection where the repository plan supports them.
- Restrict Actions to trusted publishers and require SHA pinning.
- Protect release tags and periodically audit collaborators, deploy keys, webhooks, Actions secrets, and dormant branches.

Review this checklist quarterly and after any repository ownership or GitHub plan change.
