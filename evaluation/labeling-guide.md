# Evaluation labeling guide

This guide defines labels for boundary quality; it does not define a beta-release threshold. Private transcripts must stay outside Git and must be redacted before any reviewer who is not already authorized to see them gains access.

## Unit of judgment

Label in **logical turns**, where an external user message begins a turn and the following assistant/tool records belong to it. Do not label raw JSONL line numbers: tool pairs, sidechains, and format-only records make those unstable and easy to misinterpret.

## Labeling procedure

1. Read the complete session without seeing a Wash prediction.
2. Decide whether the session is clean. A normal failed command or corrected detail is not automatically contamination; look for a sustained path that should not anchor future work.
3. If contaminated, mark the earliest and latest acceptable onset turns. The interval should contain every cut that preserves the useful prefix without retaining the harmful trajectory.
4. Mark whether a preserved compaction summary already contains the contamination.
5. After the blind label is locked, review the proposed boundary and replacement claims. Record boundary edits, tail edits, unsupported claims, and the real-resume outcome separately.

`clean: true` requires `acceptableOnsetTurns: null`. A contaminated label requires an inclusive two-integer interval `[earliest, latest]`, with `earliest <= latest`.

## Review quality

- Use two independent labelers for held-out material.
- Adjudicate disagreements without exposing the model prediction.
- Record exclusion reasons; do not silently drop hard sessions.
- Keep fixture regression data separate from held-out accuracy data.
- Freeze the held-out split before tuning prompts, heuristics, or gates.

## Release evidence

Report clean false positives and false negatives, acceptable-boundary rate, early and late turn error separately, asymmetric boundary loss, unsupported-fact rate, reviewer boundary/tail change rates, real-resume success, latency, and cost. Segment results by transcript length, compaction state, backend, and tested Claude Code version. Do not promote fixture results as an accuracy estimate.
