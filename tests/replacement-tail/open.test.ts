import { describe, it, expect } from "vitest";
import { generateTail } from "../../src/replacement-tail/index.js";
import {
  proposal,
  decision,
  failedPathClause,
  tailDeps,
} from "./helpers.js";

describe("generateTail — open mode", () => {
  const p = proposal({
    failedHypotheses: [
      { text: "rewriting the parser as a state machine", recordIndex: 6 },
    ],
    negativeConstraints: [
      "adding a new runtime dependency for tokenization",
      "changing the on-disk record schema",
    ],
    verifiedFacts: [
      { text: "the CLI must run with zero runtime dependencies", recordIndex: 2, evidence: "user statement" },
      { text: "sessions are stored as JSONL under the project dir", recordIndex: 3, evidence: "tool output" },
    ],
    openQuestions: ["should the boundary snap forward or backward on ties?"],
  });

  it("renders first-person negative constraints and never fabricates actions", () => {
    const tail = generateTail(
      decision(),
      p,
      failedPathClause(["src/parser.ts"]),
      "open",
      tailDeps(),
    );

    expect(tail.mode).toBe("open");
    expect(tail.syntheticUserMessage).toContain(
      "I want to continue from the current valid project/session context",
    );
    expect(tail.syntheticUserMessage).toContain("Do not spend more time on:");
    // Free-floating model constraints have no source record and are omitted.
    expect(tail.syntheticUserMessage).not.toContain(
      "adding a new runtime dependency for tokenization",
    );
    expect(tail.claims.every((claim) => claim.evidence.length > 0)).toBe(true);
    expect(tail.syntheticUserMessage).toContain("I know the following path does not work:");
    expect(tail.syntheticUserMessage).toContain("Open questions:");
    // First-person framing, no literal fabricated actions.
    expect(tail.syntheticUserMessage).not.toMatch(/\bI ran\b/i);
    expect(tail.syntheticUserMessage).not.toMatch(/\bI tested\b/i);
    // Reconciliation clause names the failed-path file.
    expect(tail.syntheticUserMessage).toContain("src/parser.ts");
    expect(tail.syntheticUserMessage).toContain("Revert or reconcile");
  });

  it("matches the open-mode snapshot", () => {
    const tail = generateTail(
      decision(),
      p,
      failedPathClause(["src/parser.ts"]),
      "open",
      tailDeps(),
    );
    expect(tail.syntheticUserMessage).toMatchSnapshot();
    expect(tail.syntheticAssistantMessage).toMatchSnapshot();
  });

  it("resolves auto → open when the resolution is not evidence-backed", () => {
    const tail = generateTail(
      decision(),
      proposal({ resolutionEvidence: { resolved: false, evidence: [] } }),
      failedPathClause(["src/parser.ts"]),
      "auto",
      tailDeps(),
    );
    expect(tail.mode).toBe("open");
  });

  it("renders keep/avoid hints as explicit user-owned constraints", () => {
    const deps = tailDeps();
    deps.hints = {
      keep: "the public ConfigService API",
      avoid: "a state-machine rewrite",
    };
    const tail = generateTail(decision(), proposal(), failedPathClause([]), "open", deps);
    expect(tail.syntheticUserMessage).toContain("User-owned constraints:");
    expect(tail.syntheticUserMessage).toContain("Preserve: the public ConfigService API");
    expect(tail.syntheticUserMessage).toContain("Exclude: a state-machine rewrite");
    expect(tail.claims).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: "user-constraint",
        origin: "user-hint",
        text: "Preserve: the public ConfigService API",
        evidence: [],
      }),
      expect.objectContaining({
        kind: "user-constraint",
        origin: "user-hint",
        text: "Exclude: a state-machine rewrite",
        evidence: [],
      }),
    ]));
  });
});
