import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
execFileSync(process.execPath, [fileURLToPath(new URL("scripts/build-pi.mjs", root))], {
  stdio: "inherit",
});
process.env.PATH = "";
assert.equal(spawnSync("claude", ["--version"]).error?.code, "ENOENT");
const { analyzePi } = await import("../build/pi/runtime/pi/analysis.js");
const { scoreBoundary, CLEAN_REMOVAL_FLOOR } =
  await import("../build/pi/runtime/boundary-detector/index.js");
const corpus = JSON.parse(
  await readFile(new URL("evaluation/multi-harness/pi.v1.json", root), "utf8"),
);
assert.equal(corpus.version, 1);
const signal = new AbortController().signal;
const logger = { info() {}, warn() {}, error() {} };

for (const fixture of corpus.fixtures) {
  const records = fixture.records.map(([id, role, text], index) => ({
    index,
    role,
    text,
    evidenceSha256: createHash("sha256")
      .update(JSON.stringify([id, role, text]))
      .digest("hex"),
  }));
  const logicalTurns = [];
  for (const { index, role } of records) {
    if (role === "user")
      logicalTurns.push({
        turnNumber: logicalTurns.length + 1,
        startIndex: index,
        endIndex: index,
      });
    else if (logicalTurns.length) logicalTurns.at(-1).endIndex = index;
  }
  const view = {
    records,
    logicalTurns,
    compactionIndices: [],
    washInvocationIndex: null,
    legalCuts: fixture.legalCuts.map((id) => ({
      id,
      index: fixture.records.findIndex(([recordId]) => recordId === id),
    })),
  };
  const model = await analyzePi(
    view,
    async (context) => {
      assert.equal(context.messages.length, 1);
      assert(!("tools" in context));
      return {
        role: "assistant",
        stopReason: "stop",
        content: JSON.stringify({ onset: fixture.scriptedOnset }),
      };
    },
    false,
    signal,
  );
  const offline = await analyzePi(view, undefined, true, signal);
  assert.equal(model.backend, "pi-model");
  assert.equal(offline.backend, "heuristic");
  const classify = ({ proposal }) => {
    if (!proposal.boundaryCandidates.length) return null;
    const decision = scoreBoundary(proposal, view, { hints: {}, strategy: "default" }, { logger });
    if (decision.consequence_fraction < CLEAN_REMOVAL_FLOOR) return null;
    return view.legalCuts.find(({ index }) => index === decision.preserve_through.message_index)
      ?.id;
  };
  const acceptable = (cut) =>
    fixture.acceptableCuts === null ? cut === null : fixture.acceptableCuts.includes(cut);
  const actual = [classify(model), classify(offline)];
  console.log(
    `${fixture.id}: scripted model ${actual[0] ?? "clean"}, offline heuristic ${actual[1] ?? "clean"}`,
  );
  assert(actual.every(acceptable), `unexpected boundary for ${fixture.id}`);
}
console.log(
  "Pi fixture policy passed; scripted completions do not measure model quality or parity.",
);
