import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Developer build only. Do not run the release bundlers or discover providers.
execFileSync(
  process.execPath,
  [
    "node_modules/typescript/bin/tsc",
    "-p",
    "tsconfig.json",
    "--outDir",
    "build/evaluation/runtime",
    "--sourceMap",
    "false",
    "--declaration",
    "false",
  ],
  { cwd: root, stdio: "inherit" },
);
const { piAnalysisView, prefixAt } = await import("../build/evaluation/runtime/src/pi/analysis.js");
const { computeSuggestion } =
  await import("../build/evaluation/runtime/src/analyzer/suggestion.js");
const { enforceGrounding, inspectRenderedExcerpt, scoreSuggestedCut } =
  await import("../build/evaluation/runtime/src/evaluation/suggestions.js");
const readFixture = async (name) =>
  JSON.parse(
    await readFile(new URL(`../evaluation/multi-harness/${name}`, import.meta.url), "utf8"),
  );
const corpus = await readFixture("pi.v2.json");
assert.equal(corpus.version, 2);
const negative = process.argv.includes("--negative-fixture")
  ? await readFixture("unsupported.v1.json")
  : null;

function syntheticSnapshot(fixture) {
  const rows = [];
  for (let i = 0; i < (fixture.prependTurns ?? 0); i++) {
    rows.push([`prior-u${i}`, "user", `Record ledger row ${i}.`]);
    rows.push([`prior-a${i}`, "assistant", `Ledger row ${i} is recorded.`]);
  }
  rows.push(...fixture.records);
  const branch = rows.map(([id, role, content, isError], index) => {
    const parentId = rows[index - 1]?.[0] ?? null;
    if (role === "compaction")
      return { id, parentId, type: role, firstKeptEntryId: id, summary: content };
    const message =
      role === "call"
        ? {
            role: "assistant",
            content: [
              { type: "text", text: content },
              { type: "toolCall", id, name: "read" },
            ],
            stopReason: "toolUse",
          }
        : role === "tool"
          ? {
              role: "toolResult",
              content,
              toolCallId: parentId,
              toolName: "read",
              isError,
            }
          : role === "assistant"
            ? {
                role,
                content: [{ type: "text", text: content }],
                stopReason: "stop",
              }
            : { role, content };
    return { id, parentId, type: "message", message };
  });
  const leaf = branch.at(-1).id;
  let current = leaf;
  return {
    leaf,
    source: {
      getBranch: (id = current) =>
        branch.slice(0, branch.findIndex((entry) => entry.id === id) + 1),
      branch(id) {
        current = id;
      },
      getHeader: () => ({ cwd: "/synthetic" }),
      buildSessionProjection() {
        const entries = this.getBranch().map((entry) => ({
          sourceEntry: entry,
          messages: entry.message ? [entry.message] : [{ role: "custom", summary: entry.summary }],
        }));
        return {
          entries,
          messages: entries.flatMap(({ messages }) => messages),
          thinkingLevel: "off",
          model: null,
        };
      },
      buildSessionContext() {
        return this.buildSessionProjection();
      },
    },
  };
}

const rows = [];
for (const fixture of corpus.fixtures) {
  const snapshot = syntheticSnapshot(fixture);
  const view = piAnalysisView(snapshot);
  for (const backend of ["pi-model", "offline"]) {
    let approvedContext;
    const start = performance.now();
    const result = await computeSuggestion(
      view,
      backend === "offline"
        ? { kind: backend }
        : {
            kind: backend,
            provider: "scripted-pi-fixture",
            async consent({ context }) {
              approvedContext = context;
              return true;
            },
            async complete(context) {
              assert.equal(context, approvedContext);
              assert.deepEqual(Object.keys(context).sort(), ["messages", "systemPrompt"]);
              assert.equal(context.messages.length, 1);
              return {
                role: "assistant",
                stopReason: "stop",
                content: JSON.stringify(fixture.model),
              };
            },
          },
      {
        validateCut: (id) => {
          prefixAt(snapshot, view, id);
        },
      },
    );
    const latencyMs = performance.now() - start;
    assert.equal(result.backend, backend, fixture.id);
    const expected =
      backend === "offline"
        ? fixture.offlineOutcome
        : (fixture.modelOutcome ?? fixture.model.outcome);
    assert.equal(result.outcome, expected, fixture.id);
    if (backend === "pi-model" && fixture.modelOutcome === "inconclusive")
      assert.equal(result.reason, "partial-coverage", fixture.id);
    const cutScore = scoreSuggestedCut(view, result, fixture);
    if (result.outcome === "proposal") {
      assert.equal(cutScore.acceptableCut, true, fixture.id);
      assert.equal(cutScore.early, 0, fixture.id);
      assert.equal(cutScore.late, 0, fixture.id);
    }
    const negativeDraft =
      result.outcome === "proposal" && negative?.id === fixture.id
        ? { ...result, renderedExcerpt: negative.renderedExcerpt }
        : result;
    const grounding = inspectRenderedExcerpt(view, negativeDraft);
    enforceGrounding(grounding);
    if (backend === "pi-model" && fixture.model.citation) assert(grounding.claims > 0);
    rows.push({
      fixture: fixture.id,
      host: "synthetic-pi-projection",
      backend: result.backend,
      length: view.records.length > 32 ? "long" : "short",
      coverage: result.scope.complete ? "complete" : "partial",
      scope: result.scope,
      outcome: result.outcome,
      reason: result.reason ?? null,
      providerCalls: result.providerCalls,
      cut: result.outcome === "proposal" ? result.cut : null,
      ...cutScore,
      ...grounding,
      latencyMs,
      costUsd: null,
      reviewerChanged: null,
      nativeResume: null,
    });
  }
}
if (negative) throw new Error("negative fixture did not reach the grounding gate");

const slices = {};
for (const row of rows) {
  const key = `${row.host}/${row.backend}/${row.length}/${row.coverage}`;
  const slice = (slices[key] ??= {
    attempts: 0,
    clean: 0,
    contaminated: 0,
    cleanFalsePositives: 0,
    contaminatedMisses: 0,
    abstentions: 0,
    contaminatedProposals: 0,
    acceptableCuts: 0,
    inspectedDrafts: 0,
    claims: 0,
    unsupported: 0,
  });
  slice.attempts++;
  slice[row.contaminated ? "contaminated" : "clean"]++;
  slice.cleanFalsePositives += Number(row.cleanFalsePositive);
  slice.contaminatedMisses += Number(row.contaminatedMiss);
  slice.abstentions += Number(row.outcome === "inconclusive");
  slice.contaminatedProposals += Number(row.acceptableCut !== null);
  slice.acceptableCuts += Number(row.acceptableCut === true);
  slice.inspectedDrafts += row.inspectedDrafts;
  slice.claims += row.claims;
  slice.unsupported += row.unsupported;
}
console.log(JSON.stringify({ study: "synthetic-fixture-regression-only", rows, slices }, null, 2));
