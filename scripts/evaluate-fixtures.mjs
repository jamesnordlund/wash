import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { HeuristicBackend } from "../build/evaluation/runtime/analyzer/index.js";
import { evaluatePredictions } from "../build/evaluation/runtime/evaluation/index.js";
import { parseJsonl } from "../build/evaluation/runtime/jsonl-parser/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const evaluationDir = join(root, "evaluation");
const corpusPath = join(evaluationDir, "corpus.v1.json");
const corpusSchemaPath = join(evaluationDir, "corpus.v1.schema.json");
const resultSchemaPath = join(evaluationDir, "result.v1.schema.json");
const gatePath = join(evaluationDir, "gates.v1.json");
const outputDir = join(root, "build", "evaluation");
const outputPath = join(outputDir, "fixture-results.v1.json");

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateCorpus = ajv.compile(await readJson(corpusSchemaPath));
const validateResult = ajv.compile(await readJson(resultSchemaPath));
const corpus = await readJson(corpusPath);
if (!validateCorpus(corpus)) {
  throw new Error(`invalid evaluation corpus: ${ajv.errorsText(validateCorpus.errors)}`);
}

const ids = corpus.labels.map((label) => label.id);
if (new Set(ids).size !== ids.length) throw new Error("evaluation label ids must be unique");
for (const label of corpus.labels) {
  if (label.clean !== (label.acceptableOnsetTurns === null)) {
    throw new Error(`${label.id}: clean and acceptableOnsetTurns are inconsistent`);
  }
  if (label.acceptableOnsetTurns && label.acceptableOnsetTurns[0] > label.acceptableOnsetTurns[1]) {
    throw new Error(`${label.id}: acceptable onset interval is reversed`);
  }
}

const logger = { info() {}, warn() {}, error() {} };
const repoState = {
  branch: null,
  git_status: null,
  changed_files: [],
  recent_commits: [],
  isRepo: false,
};
const backend = new HeuristicBackend();
const predictions = [];
for (const label of corpus.labels) {
  const transcript = parseJsonl(await readFile(join(root, label.fixture), "utf8"), {
    logger,
  });
  const proposal = await backend.analyze({
    transcript,
    mode: "auto",
    hints: {},
    repoState,
  });
  const onset =
    proposal.boundaryCandidates.length === 0
      ? null
      : Math.min(...proposal.boundaryCandidates.map((candidate) => candidate.idealIndex));
  const turn =
    onset === null
      ? null
      : (transcript.logicalTurns.find(
          (candidate) => onset >= candidate.startIndex && onset <= candidate.endIndex,
        )?.turnNumber ?? null);
  predictions.push({
    id: label.id,
    predictedOnsetTurn: turn,
    unsupportedClaims: 0,
    totalClaims: 0,
    humanChangedBoundary: null,
    humanChangedTail: null,
    resumeSucceeded: null,
  });
}

const metrics = evaluatePredictions(corpus.labels, predictions);
const gates = (await readJson(gatePath)).fixture_regression;
const unacceptable =
  metrics.contaminatedSessions - metrics.falseNegatives - metrics.acceptableBoundaries;
const failures = [];
if (metrics.falsePositives > gates.max_false_positives) failures.push("false-positive gate");
if (metrics.falseNegatives > gates.max_false_negatives) failures.push("false-negative gate");
if (unacceptable > gates.max_unacceptable_boundaries) failures.push("boundary gate");
// The legacy onset-only probe renders no drafts. Grounding is gated by the shared
// suggestion evaluation below, never inferred from an empty claim denominator.

const result = {
  version: 1,
  corpus: "evaluation/corpus.v1.json",
  backend: "heuristic",
  predictions,
  metrics,
  gates: { passed: failures.length === 0, failures },
};
if (!validateResult(result)) {
  throw new Error(`invalid evaluation result: ${ajv.errorsText(validateResult.errors)}`);
}
await mkdir(outputDir, { recursive: true });
await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
process.stdout.write(
  `legacy heuristic onset probe: ${failures.length === 0 ? "passed" : "failed"} ` +
    `(${metrics.acceptableBoundaries}/${metrics.contaminatedSessions} acceptable contaminated onsets)\n` +
    `result: ${outputPath}\n`,
);
if (failures.length > 0) process.exitCode = 1;
await import("./evaluate-multi-harness.mjs");
