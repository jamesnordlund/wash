# Boundary evaluation workstream

Evaluation is separate from release packaging and readiness. Checked-in fixtures are deterministic regressions, not held-out accuracy, installed-host, native-continuation, or artifact evidence. Suggestions are development-only and are not distributed in the Claude or Pi preview workflows.

## Historical heuristic regression

`npm run eval:fixtures` runs the historical Claude-shaped onset probe over public labels in `corpus.v1.json` and then imports the scripted suggestion regression below. The historical probe writes a schema-validated report under `build/evaluation/`. `gates.v1.json` guards known false positives, false negatives, and unacceptable onset boundaries.

This probe neither selects native shipping cuts nor renders shipping drafts. An empty claim denominator is unavailable, not a measured zero unsupported-claim rate.

## Scripted suggestion regression

`node scripts/evaluate-multi-harness.mjs` exercises development suggestion selection and excerpt rendering on synthetic Pi projections using offline and scripted backends, not a hosted model. It scores selected cuts after native cut validation and checks rendered excerpts for eligible user quotes or tool observations, including error and redaction labels.

The report includes per-case outcomes, early/late turn error where applicable, scripted provider call counts, coverage, fixture latency, and slice counts for clean false positives, contaminated misses, abstentions, acceptable cuts, inspected drafts, and supported/unsupported claims. Real-model cost, reviewer changes, and native resume are unavailable. The unsupported-claim rate is also unavailable when no claims were rendered.

Use `node scripts/evaluate-multi-harness.mjs --negative-fixture` to check rejection of an unsupported rendered claim. It must fail at the grounding gate (`unsupported rendered claims`); failure before that gate is not evidence of claim rejection.

These regressions are separate from packaged Claude/Pi smokes and do not clear publication or suggestion distribution.

## Codex grounding fixture: prospective, not executed

`multi-harness/codex-handoff/grounding.v1.json` is a prospective rubric fixture with status `prospective-not-executed`. It contains three future cases but no committed runner result, external-model execution, candidate-bound output, adjudication, score, or pass state.

Neither `npm run eval:fixtures` nor `node scripts/evaluate-multi-harness.mjs` executes this Codex fixture. Fixture presence is not grounding evidence. The Codex loopback smoke uses a canned provider response and establishes mechanics only; it provides no named-model, grounding, hallucination, prompt-adherence, native-continuation, or suggestion-quality result.

## Held-out suggestion release gate

`evaluation/suggestions-gate.v1.json` remains exactly `blocked-no-held-out-evidence`. No representative held-out results or approved hosted study runs are available. The frozen [suggestion protocol](suggestions-protocol.v1.md) governs any future separately authorized opt-in study.

Before tuning, freeze family-grouped train/development/held-out splits, native cut labels, and host/backend configurations. Follow the [labeling guide](labeling-guide.md) for independent blind labeling and adjudication. Keep sources, labels, predictions, payloads, and judgments separate and out of Git, and obtain authorization before sending any data to a provider.

Apply preregistered thresholds per host/profile and backend, not to pooled runs. Report denominators, early/late error, asymmetric loss, coverage, abstentions, rendered-claim grounding, reviewer edits, native resumes, end-to-end latency, and billed cost. Missing, stale, unavailable, failed, or unverifiable required evidence remains blocked; synthetic regressions and loopback mechanics cannot substitute for held-out evidence.
