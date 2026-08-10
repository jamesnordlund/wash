import { describe, it, expect } from "vitest";
import { generateTail } from "../../src/replacement-tail/index.js";
import { proposal, decision, cleanClause, tailDeps } from "./helpers.js";

describe("generateTail — closed mode", () => {
  const resolved = proposal({
    resolutionEvidence: {
      resolved: true,
      evidence: [
        "keep the parser line-based and add a thin classifier",
        "the resume smoke test passed on the reconstructed clone",
      ],
      recordIndices: [2],
    },
    failedHypotheses: [
      { text: "rewriting the parser as a state machine", recordIndex: 6 },
    ],
    verifiedFacts: [
      { text: "zero runtime dependencies is a hard requirement", recordIndex: 2, evidence: "user statement" },
    ],
  });

  const unresolved = proposal({
    resolutionEvidence: { resolved: false, evidence: [] },
    failedHypotheses: [
      { text: "rewriting the parser as a state machine", recordIndex: 6 },
    ],
    verifiedFacts: [
      { text: "zero runtime dependencies is a hard requirement", recordIndex: 2, evidence: "user statement" },
    ],
  });

  it("includes the canonical direction only when evidence-backed", () => {
    const withEvidence = generateTail(
      decision(),
      resolved,
      cleanClause(),
      "closed",
      tailDeps(),
    );
    expect(withEvidence.syntheticUserMessage).toContain(
      "Use this as the canonical direction:",
    );
    expect(withEvidence.syntheticUserMessage).toContain(
      "keep the parser line-based and add a thin classifier",
    );
    expect(withEvidence.syntheticUserMessage).toContain("Do not revisit:");
  });

  it("omits the canonical direction when the closed mode lacks evidence", () => {
    const withoutEvidence = generateTail(
      decision(),
      unresolved,
      cleanClause(),
      "closed",
      tailDeps(),
    );
    expect(withoutEvidence.syntheticUserMessage).not.toContain(
      "Use this as the canonical direction:",
    );
    // The rest of the closed skeleton is still present.
    expect(withoutEvidence.syntheticUserMessage).toContain(
      "I have already determined the successful route",
    );
    expect(withoutEvidence.syntheticUserMessage).toContain("Do not revisit:");
  });

  it("resolves auto → closed only with strong evidence", () => {
    const auto = generateTail(decision(), resolved, cleanClause(), "auto", tailDeps());
    expect(auto.mode).toBe("closed");
    const autoNoEvidence = generateTail(
      decision(),
      unresolved,
      cleanClause(),
      "auto",
      tailDeps(),
    );
    expect(autoNoEvidence.mode).toBe("open");
  });

  it("matches the closed-mode snapshot", () => {
    const tail = generateTail(decision(), resolved, cleanClause(), "closed", tailDeps());
    expect(tail.syntheticUserMessage).toMatchSnapshot();
  });
});
