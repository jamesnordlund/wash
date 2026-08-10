# Boundary evaluation corpus

`corpus.v1.json` establishes the versioned label and logical-turn unit consumed
by `src/evaluation`. The checked-in entries are regression labels, not a held-out
accuracy claim. Real private sessions should be labeled outside the repository,
kept out of git, and evaluated with the same schema and reducer.

The reducer reports clean false positives/negatives, acceptable-boundary count,
early and late turn error separately, asymmetric boundary loss, unsupported-fact
rate, reviewer change rates, real-resume success, latency, and cost.
