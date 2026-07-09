import { describe, it, expect, vi } from "vitest";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";
import { modifiedRegionSchemaCheck } from "../../src/cli/schema-check.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { WashAbort } from "../../src/core/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const HIGH_CANDIDATE = { confidence: "high" as const, summary: "onset", evidence: ["e"] };

describe("modifiedRegionSchemaCheck (unit)", () => {
  it("throws WashAbort when an unknown type is inside the modified region", () => {
    const t = parseJsonl(loadFixture("unknown-type-in-modified-region.jsonl"), {
      logger: silentLogger,
    });
    // removeFrom = 2 → region [2..end) includes the unknown at index 3.
    expect(() => modifiedRegionSchemaCheck(t, 2)).toThrow(WashAbort);
  });

  it("tolerates an unknown type in the untouched prefix", () => {
    const t = parseJsonl(loadFixture("unknown-type-in-prefix.jsonl"), {
      logger: silentLogger,
    });
    // removeFrom = 3 → unknown at index 1 is in the prefix; no abort.
    expect(() => modifiedRegionSchemaCheck(t, 3)).not.toThrow();
  });
});

describe("timing: unknown record in modified region aborts before any write", () => {
  it("aborts (exit 3) AFTER tail generation but BEFORE any write; nothing written", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput(
      "unknown-type-in-modified-region.jsonl",
    );
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // Onset at index 2 → remove_from = 2, so the unknown at index 3 is modified.
    const deps = baseDeps(cwd, {
      boundaryCandidates: [{ idealIndex: 2, ...HIGH_CANDIDATE }],
    });

    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    expect(code).toBe(3);

    // Timing proof: the boundary-detector ran (its log line is present), so the
    // pipeline reached tail generation — yet the abort left NOTHING on disk. No
    // clone in the project dir, and no `.claude/washes` tree (manifest/backup/
    // gitignore) under the cwd.
    expect(deps.lines.some((l) => l.includes("boundary-detector"))).toBe(true);
    expect(deps.lines.some((l) => l.startsWith("clone-writer") || l.startsWith("manifest"))).toBe(false);
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    const projectEntries = await readdir(join(dir, "project"));
    expect(projectEntries).toEqual(["sess.jsonl"]);

    await cleanIn();
    await cleanCwd();
  });

  it("companion: an unknown type only in the prefix does NOT abort (copied verbatim)", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput(
      "unknown-type-in-prefix.jsonl",
    );
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // Onset at index 3 → remove_from = 3; the unknown at index 1 stays in the prefix.
    const deps = baseDeps(cwd, {
      boundaryCandidates: [{ idealIndex: 3, ...HIGH_CANDIDATE }],
    });

    const stdout: string[] = [];
    const outSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout.push(chunk.toString());
        return true;
      });
    // --force bypasses the clean-session gates: this fixture is a happy prefix with
    // no heuristic contamination signal, so the PRE-gate would otherwise no-op it;
    // here we want the injected boundary to exercise prefix schema-tolerance.
    const code = await run(["--input", originalPath, "--heuristics-only", "--force"], deps);
    outSpy.mockRestore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    // The clone contains the unknown-type record copied verbatim.
    const cloneEntries = await readdir(join(originalPath, ".."));
    const clone = cloneEntries.find((e) => e === "u-0.jsonl");
    expect(clone).toBeTruthy();
    const cloneText = await readFile(join(originalPath, "..", clone!), "utf8");
    expect(cloneText).toContain("telemetry-beacon");

    await cleanIn();
    await cleanCwd();
  });
});
