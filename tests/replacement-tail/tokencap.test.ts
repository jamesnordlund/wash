import { describe, it, expect } from "vitest";
import { generateTail } from "../../src/replacement-tail/index.js";
import { proposal, decision, failedPathClause, tailDeps } from "./helpers.js";

function bigProposal() {
  const many = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `${prefix} ${i} ${"x".repeat(40)}`);
  return proposal({
    failedHypotheses: many(10, "ruled-out hypothesis").map((text) => ({
      text,
      recordIndex: 6,
    })),
    negativeConstraints: many(10, "do not do"),
    verifiedFacts: many(10, "verified fact").map((text) => ({
      text,
      recordIndex: 2,
    })),
    openQuestions: many(10, "open question"),
  });
}

describe("token cap enforcement", () => {
  it("a very large tail is hard-capped to <= cap", () => {
    const cap = 130;
    const tail = generateTail(
      decision(),
      bigProposal(),
      failedPathClause(["src/big.ts"]),
      "open",
      tailDeps(cap),
    );
    expect(tail.tokenEstimate).toBeLessThanOrEqual(cap);
  });

  it("preserves the skeleton, reconciliation clause, and next-action under cap", () => {
    const cap = 130;
    const tail = generateTail(
      decision(),
      bigProposal(),
      failedPathClause(["src/big.ts"]),
      "open",
      tailDeps(cap),
    );
    expect(tail.syntheticUserMessage).toContain(
      "I want to continue from the current valid project/session context",
    );
    // Reconciliation clause preserved (names the failed-path file).
    expect(tail.syntheticUserMessage).toContain("src/big.ts");
    // Next-action preserved.
    expect(tail.syntheticUserMessage).toContain("Please re-evaluate from this point");
  });

  it("does not truncate a small tail", () => {
    const tail = generateTail(
      decision(),
      proposal({ verifiedFacts: [{ text: "a fact", recordIndex: 2 }] }),
      failedPathClause(["src/x.ts"]),
      "open",
      tailDeps(800),
    );
    expect(tail.syntheticUserMessage).toContain("a fact");
    expect(tail.tokenEstimate).toBeLessThanOrEqual(800);
  });
});
