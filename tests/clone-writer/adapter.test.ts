import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { recognizeClaudeSession } from "../../src/clone-writer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

describe("claude-jsonl adapter recognition", () => {
  it("recognizes the pinned native fixture shape", () => {
    const transcript = parseJsonl(loadFixture("user-correction.jsonl"), {
      logger: silentLogger,
    });
    expect(recognizeClaudeSession(transcript)).toEqual({
      recognized: true,
      reasons: [],
      detectedVersion: "2.1.220",
    });
  });

  it("abstains on an unknown source type even when it is in the prefix", () => {
    const transcript = parseJsonl(loadFixture("unknown-type-in-prefix.jsonl"), {
      logger: silentLogger,
    });
    const result = recognizeClaudeSession(transcript);
    expect(result.recognized).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/not recognized/i);
  });

  it("abstains when no native external-user record can template the corrective turn", () => {
    const transcript = parseJsonl(
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        parentUuid: null,
        sessionId: "s",
        message: { role: "assistant", content: "hi" },
      }) + "\n",
      { logger: silentLogger },
    );
    expect(recognizeClaudeSession(transcript).reasons.join(" ")).toMatch(/external user/i);
  });

  it("recognizes the versioned sanitized 2.1.220 compatibility fixture", async () => {
    const text = await readFile(
      new URL("../fixtures/compatibility/claude-code-2.1.220-basic.jsonl", import.meta.url),
      "utf8",
    );
    const result = recognizeClaudeSession(parseJsonl(text, { logger: silentLogger }));
    expect(result.recognized).toBe(true);
    expect(result.detectedVersion).toBe("2.1.220");
  });

  it.each(["2.1.221", "2.2.0", "3.0.0"])(
    "accepts structurally compatible but untested Claude Code %s",
    (version) => {
      const text = loadFixture("user-correction.jsonl").replaceAll("2.1.220", version);
      const result = recognizeClaudeSession(parseJsonl(text, { logger: silentLogger }));
      expect(result.recognized).toBe(true);
      expect(result.detectedVersion).toBe(version);
    },
  );

  it("abstains when the recorded Claude Code version is malformed", () => {
    const text = loadFixture("user-correction.jsonl").replaceAll("2.1.220", "rolling");
    const result = recognizeClaudeSession(parseJsonl(text, { logger: silentLogger }));
    expect(result.recognized).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/semantic version/i);
  });

  it("abstains when a message violates the native record schema", () => {
    const text = loadFixture("user-correction.jsonl").replace(
      '"message":{"role":"user","content":"Please rename the config loader to ConfigService."}',
      '"message":{"role":"assistant"}',
    );
    const result = recognizeClaudeSession(parseJsonl(text, { logger: silentLogger }));
    expect(result.recognized).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/role\/type mismatch|invalid message content/i);
  });
});
