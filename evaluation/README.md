# Boundary evaluation workstream

The evaluation system is deliberately separate from release packaging. `corpus.v1.json` contains public fixture-regression labels, its schema fixes the logical-turn label contract, and `npm run eval:fixtures` produces a schema-validated result under `build/evaluation/`.

The checked-in corpus is a deterministic regression suite, **not** a held-out accuracy claim. Its enforced gates only prevent known fixture behavior from regressing. `gates.v1.json` intentionally leaves beta-readiness thresholds undefined until representative private evidence exists.

## Private held-out study

1. Copy the corpus shape into `evaluation/private/`, which Git ignores.
2. Freeze train/development/held-out membership before tuning.
3. Follow [labeling-guide.md](labeling-guide.md), including blind double-labeling and adjudication.
4. Run both heuristic and model-backed predictions, storing prediction records separately from labels.
5. Use `evaluatePredictions` from `src/evaluation` to reduce results, then report slices by transcript length, compaction, backend, and Claude Code version.
6. Define beta thresholds in a reviewed, versioned gate file only after baseline confidence intervals and failure review are available.

The reducer reports clean false positives/negatives, acceptable-boundary count, early and late turn error separately, asymmetric boundary loss, unsupported-fact rate, reviewer change rates, real-resume success, latency, and cost.
