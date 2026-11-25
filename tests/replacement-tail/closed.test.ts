import { describe, it, expect } from "vitest";
import { applyTailReview, generateTail } from "../../src/replacement-tail/index.js";
import { rec } from "../transcript-model/fixtures.js";
import { proposal, cleanClause, tailDeps } from "./helpers.js";

describe("generateTail — closed mode", () => {
  const direction = "keep the parser line-based and add a thin classifier";
  const confirmation = `I confirm this is the successful direction: ${direction}`;
  function sourceDeps(content: unknown = confirmation, role: "user" | "assistant" = "user") {
    const deps = tailDeps();
    const parsed = { type: role, message: { role, content } };
    deps.transcript!.records[2] = rec({
      index: 2,
      type: role,
      parsed,
      raw: JSON.stringify(parsed),
    });
    return deps;
  }

  const resolved = proposal({
    resolutionEvidence: {
      resolved: true,
      evidence: [direction, "the resume smoke test passed on the reconstructed clone"],
      recordIndices: [2],
    },
    failedHypotheses: [{ text: "rewriting the parser as a state machine", recordIndex: 6 }],
    verifiedFacts: [
      { text: direction, recordIndex: 2 },
      {
        text: "zero runtime dependencies is a hard requirement",
        recordIndex: 2,
        evidence: "user statement",
      },
    ],
  });

  const unresolved = proposal({
    resolutionEvidence: { resolved: false, evidence: [] },
    failedHypotheses: [{ text: "rewriting the parser as a state machine", recordIndex: 6 }],
    verifiedFacts: [
      {
        text: "zero runtime dependencies is a hard requirement",
        recordIndex: 2,
        evidence: "user statement",
      },
    ],
  });

  it("includes the canonical direction only when evidence-backed", () => {
    const withEvidence = generateTail(resolved, cleanClause(), "closed", sourceDeps());
    expect(withEvidence.syntheticUserMessage).toContain("Use this as the canonical direction:");
    expect(withEvidence.syntheticUserMessage).toContain(
      "keep the parser line-based and add a thin classifier",
    );
    expect(withEvidence.syntheticUserMessage).toContain("Do not revisit:");
    expect(withEvidence.claims.filter(({ text }) => text === direction)).toEqual([
      expect.objectContaining({
        kind: "canonical-direction",
        evidence: [{ recordIndex: 2, sourceRecordSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
      }),
    ]);
    expect(withEvidence.syntheticUserMessage).not.toContain("smoke test passed");
  });

  it.each([
    [
      "unrelated confirmation",
      confirmation.replace(direction, "add an unrelated lint rule"),
      "user",
    ],
    ["bare acknowledgement", "Confirmed.", "user"],
    ["assistant assertion", confirmation, "assistant"],
    ["negated confirmation", confirmation.replace("I confirm", "I do not confirm"), "user"],
    ["conditional example", `If tests pass, ${confirmation}`, "user"],
    ["contradictory continuation", `${confirmation}\nActually, use a different parser.`, "user"],
    [
      "unrelated tool pass",
      [{ type: "tool_result", tool_use_id: "t1", content: "Tests passed" }],
      "user",
    ],
  ] as const)("rejects %s as direction evidence", (_label, content, role) => {
    const deps = sourceDeps(content, role);
    const closed = generateTail(resolved, cleanClause(), "closed", deps);
    expect(closed.mode).toBe("closed");
    expect(closed.syntheticUserMessage).not.toMatch(/successful route|canonical direction/);
    expect(generateTail(resolved, cleanClause(), "auto", deps).mode).toBe("open");
  });

  it("requires the confirmation to be cited", () => {
    for (const recordIndices of [[1], [], [99]]) {
      const uncited = {
        ...resolved,
        resolutionEvidence: { ...resolved.resolutionEvidence, recordIndices },
      };
      expect(generateTail(uncited, cleanClause(), "auto", sourceDeps()).mode).toBe("open");
    }
  });

  it("rejects an exact confirmation excerpt that still makes the direction conditional", () => {
    const conditional = `${direction} only when the smoke test passes`;
    const conditionalProposal = {
      ...resolved,
      resolutionEvidence: { ...resolved.resolutionEvidence, evidence: [conditional] },
    };
    const deps = sourceDeps(confirmation.replace(direction, conditional));
    expect(generateTail(conditionalProposal, cleanClause(), "auto", deps).mode).toBe("open");
  });

  it("omits the canonical direction when the closed mode lacks evidence", () => {
    const withoutEvidence = generateTail(unresolved, cleanClause(), "closed", tailDeps());
    expect(withoutEvidence.mode).toBe("closed");
    expect(withoutEvidence.syntheticUserMessage).not.toMatch(
      /successful route|canonical direction/,
    );
    expect(withoutEvidence.syntheticUserMessage).toContain("Please continue from this point");
    expect(withoutEvidence.syntheticUserMessage).toContain("Do not revisit:");
  });

  it.each([null, "Try the thin classifier."])(
    "uses neutral wording when the last supported direction is revised to %s",
    (text) => {
      const tail = generateTail(resolved, cleanClause(), "closed", sourceDeps());
      const directions = tail.claims.filter(({ kind }) => kind === "canonical-direction");
      const edits = directions.map(({ id }) => ({ claimId: id, text }));
      const reviewed = applyTailReview(tail, edits, 800);
      expect(reviewed.mode).toBe("closed");
      expect(reviewed.syntheticUserMessage).not.toMatch(/successful route|canonical direction/);
      expect(reviewed.syntheticUserMessage).toContain("Please continue from this point");
      expect(reviewed.claims.filter(({ kind }) => kind === "canonical-direction")).toEqual(
        text ? [expect.objectContaining({ text, origin: "reviewer", evidence: [] })] : [],
      );
      if (text) expect(reviewed.syntheticUserMessage).toContain(`Reviewer guidance:\n- ${text}`);
    },
  );

  it("resolves auto → closed only with strong evidence", () => {
    const auto = generateTail(resolved, cleanClause(), "auto", sourceDeps());
    expect(auto.mode).toBe("closed");
    const directionClaim = auto.claims.find(({ text }) => text === direction)!;
    expect(applyTailReview(auto, [{ claimId: directionClaim.id, text: null }], 800).mode).toBe(
      "open",
    );
    const autoNoEvidence = generateTail(unresolved, cleanClause(), "auto", tailDeps());
    expect(autoNoEvidence.mode).toBe("open");
  });

  it("matches the closed-mode snapshot", () => {
    const tail = generateTail(resolved, cleanClause(), "closed", sourceDeps());
    expect(tail.syntheticUserMessage).toMatchSnapshot();
  });
});
