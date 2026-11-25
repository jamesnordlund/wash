import { describe, expect, it } from "vitest";
import { buildWashPlan } from "../../src/wash-plan/index.js";
import { manifestContext } from "../manifest/helpers.js";

describe("WashPlan", () => {
  it("captures the deterministic reviewed artifact before vendor byte construction", () => {
    const context = manifestContext();
    const plan = buildWashPlan({
      sourcePath: context.source.originalPath,
      sourceSessionId: context.source.sessionId ?? null,
      sourceByteHash: "a".repeat(64),
      boundary: context.decision,
      replacement: context.tail,
      sampling: null,
    });
    expect(plan.source).toEqual(
      expect.objectContaining({
        adapter: "claude-jsonl",
        adapterCompatibilityPolicy: "structural-fingerprint",
      }),
    );
    expect(plan.confidence.decision).toBe("review-required");
    expect(plan.boundary).toBe(context.decision);
    expect(plan.replacement).toBe(context.tail);
  });
});
