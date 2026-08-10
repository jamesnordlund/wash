import { describe, it, expect, afterEach } from "vitest";
import { readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  ContinuationFallbackWriter,
  ForkSessionAdapter,
} from "../../src/clone-writer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";
import { stageSource, tail, fixedClock, seqUuidGen } from "./helpers.js";

const parserDeps = { logger: silentLogger };

function deps() {
  return { uuid: seqUuidGen(), clock: fixedClock(), logger: silentLogger, cwd: process.cwd() };
}

describe("ContinuationFallbackWriter", () => {
  let staged: { dir: string } | null = null;

  afterEach(async () => {
    if (staged) await rm(staged.dir, { recursive: true, force: true });
    staged = null;
  });

  it("writes a degraded continuation file with the corrective tail and flags degraded", async () => {
    const s = await stageSource("crlf-utf8.jsonl", "sess-cr");
    staged = s;
    const transcript = parseJsonl(loadFixture("crlf-utf8.jsonl"), parserDeps);

    const writerDeps = deps();
    const candidate = await ContinuationFallbackWriter.stage(
      {
        transcript,
        preserveThroughIndex: 1,
        tail: tail(),
        source: s.source,
        newSessionId: "n-1",
      },
      writerDeps,
    );
    const result = await ContinuationFallbackWriter.publish(candidate, writerDeps);

    expect(result.degraded).toBe(true);
    expect(result.backupPath).toBe("");
    const content = await readFile(result.clonePath, "utf8");
    expect(content).toContain("degraded");
    expect(content).toContain(tail().syntheticUserMessage);
    // Original session file is untouched (clone is a distinct .md file).
    expect(dirname(result.clonePath)).toBe(dirname(s.source.originalPath!));
    expect(result.clonePath.endsWith(".md")).toBe(true);
  });
});

describe("ForkSessionAdapter (documented stub)", () => {
  it("throws — native fork cannot substitute a synthetic tail", async () => {
    const s = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(loadFixture("crlf-utf8.jsonl"), parserDeps);
    await expect(
      ForkSessionAdapter.stage(
        {
          transcript,
          preserveThroughIndex: 1,
          tail: tail(),
          source: s.source,
          newSessionId: "n-1",
        },
        deps(),
      ),
    ).rejects.toThrow(/fork-session/i);
    await rm(s.dir, { recursive: true, force: true });
  });
});
