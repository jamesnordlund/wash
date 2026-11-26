# Boundary evaluation workstream

Evaluation is separate from release packaging. Checked-in fixtures are deterministic regressions, **not** held-out accuracy or installed-host evidence. Suggestions are development-only and are not distributed in the Claude or Pi preview workflows.

## Historical heuristic regression

`npm run eval:fixtures` runs the historical Claude-shaped onset probe over the public labels in `corpus.v1.json`, then the scripted suggestion regression below. The historical probe writes a schema-validated report under `build/evaluation/`. `gates.v1.json` guards known false positives, false negatives, and unacceptable onset boundaries. This probe neither selects native cuts nor renders drafts; an empty claim denominator is unavailable, not a measured zero unsupported-claim rate.

## Scripted suggestion regression

Run `node scripts/evaluate-multi-harness.mjs` with the locked dependencies installed. It exercises development suggestion selection and excerpt rendering on synthetic Pi projections, using offline and scripted model backends, not a hosted model. It scores selected cuts after native cut validation and checks rendered excerpts for eligible user quotes or tool observations, including error and redaction labels.

The report includes per-case outcomes, early and late turn error where applicable, scripted provider call counts, coverage, fixture latency, and slice counts for clean false positives, contaminated misses, abstentions, acceptable cuts, inspected drafts, and supported or unsupported claims. Real model cost, reviewer changes, and native resume are unavailable. So is the unsupported-claim rate when no claims were rendered. The packaged Pi preview smoke is separate from these regressions, and synthetic native candidate checks are not shipping approval, resume, or suggestion-quality evidence.

Use `node scripts/evaluate-multi-harness.mjs --negative-fixture` to check rejection of an unsupported rendered claim. Require a failure at the grounding gate (`unsupported rendered claims`); a run that fails before reaching the gate is not evidence of rejection.

## Held-out suggestion release gate

No representative held-out results or approved hosted study runs are available. The frozen suggestion protocol and versioned gate under `evaluation/` govern any future opt-in release. Before tuning, freeze family-grouped train/development/held-out splits, native cut labels, and host/backend configurations. Follow the [labeling guide](labeling-guide.md) for independent blind labeling and adjudication. Keep sources, labels, and predictions separate and out of Git, and obtain authorization before sending any data to a provider.

Apply the preregistered thresholds per host/profile and backend, not to pooled runs. Report denominators, early and late error, asymmetric loss, coverage, abstentions, rendered-claim grounding, reviewer edits, native resumes, end-to-end latency, and billed cost. Missing required evidence, any unsupported claim, or a failed gate blocks suggestion distribution; a passing synthetic regression does not substitute for that evidence.
