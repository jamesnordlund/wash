import { describe, it, expect } from "vitest";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { AnalyzerInput } from "../../src/analyzer/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };

function inputFor(fixture: string, hints = {}): AnalyzerInput {
  const transcript = parseJsonl(loadFixture(fixture), parserDeps);
  return {
    transcript,
    mode: "auto",
    hints,
    repoState: {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    },
  };
}

describe("HeuristicBackend — signal detection", () => {
  it("names heuristic", () => {
    expect(new HeuristicBackend().name).toBe("heuristic");
  });

  it("detects a user-correction onset candidate", async () => {
    const proposal = await new HeuristicBackend().analyze(
      inputFor("user-correction.jsonl"),
    );
    expect(proposal.boundaryCandidates.length).toBeGreaterThanOrEqual(1);
    // The corrected assistant over-reach is at record index 1 (the onset).
    expect(
      proposal.boundaryCandidates.some((c) => c.idealIndex === 1),
    ).toBe(true);
  });

  it("detects a repeated-failed-loop onset candidate", async () => {
    const proposal = await new HeuristicBackend().analyze(
      inputFor("repeated-failed-loop.jsonl"),
    );
    expect(proposal.boundaryCandidates.length).toBeGreaterThanOrEqual(1);
    expect(
      proposal.testResults.some((r) => r.result === "fail"),
    ).toBe(true);
  });
});

describe("HeuristicBackend — conservative classification", () => {
  it("does NOT promote assistant speculation to verified facts", async () => {
    const proposal = await new HeuristicBackend().analyze(
      inputFor("unresolved.jsonl"),
    );
    // Assistant records speculate ("might be a race condition", "still unclear").
    expect(proposal.agentSpeculation.length).toBeGreaterThanOrEqual(1);
    const verifiedText = proposal.verifiedFacts.map((f) => f.text).join(" ");
    expect(verifiedText).not.toContain("race condition");
    expect(verifiedText).not.toContain("Still unclear");
    // Every verified fact carries evidence.
    for (const fact of proposal.verifiedFacts) {
      expect(fact.evidence).toBeTruthy();
    }
  });

  it("marks a session resolved only with tool/user evidence", async () => {
    const resolved = await new HeuristicBackend().analyze(
      inputFor("resolved-with-evidence.jsonl"),
    );
    expect(resolved.resolutionEvidence.resolved).toBe(true);
    expect(resolved.resolutionEvidence.evidence.length).toBeGreaterThanOrEqual(1);

    const unresolved = await new HeuristicBackend().analyze(
      inputFor("unresolved.jsonl"),
    );
    expect(unresolved.resolutionEvidence.resolved).toBe(false);
  });
});

describe("HeuristicBackend — hint biasing", () => {
  it("adds a hinted candidate biased toward the avoided concept", async () => {
    const withHint = await new HeuristicBackend().analyze(
      inputFor("user-correction.jsonl", { avoid: "renaming only understood" }),
    );
    const noHint = await new HeuristicBackend().analyze(
      inputFor("user-correction.jsonl"),
    );
    // The hint measurably changes the candidate set (a new hinted onset at the
    // "Understood, renaming only" record appears).
    expect(withHint.boundaryCandidates).not.toEqual(noHint.boundaryCandidates);
    expect(
      withHint.boundaryCandidates.some((c) => c.idealIndex === 3),
    ).toBe(true);
  });
});
