import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { writeErrorReport } from "../../src/validation/index.js";
import type { ValidationReport } from "../../src/validation/index.js";
import { fixedClock } from "../clone-writer/helpers.js";

const FILENAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-wash-error\.md$/;

const report: ValidationReport = {
  ok: false,
  checks: [
    { id: "clone-exists", ok: true, detail: "ok" },
    { id: "no-forbidden-framing", ok: false, detail: "forbidden phrase(s): prior agent" },
    { id: "ordering", ok: true, detail: "monotonic" },
    { id: "original-unmodified", ok: false, detail: "original session bytes changed during wash" },
  ],
};

describe("writeErrorReport", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("writes <TS>Z-wash-error.md naming each failed check with no colon in the name", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-err-"));
    const path = await writeErrorReport(report, dir, { clock: fixedClock() });

    expect(basename(path)).toMatch(FILENAME);
    expect(basename(path)).not.toContain(":");

    const md = await readFile(path, "utf8");
    expect(md).toContain("# Wash validation failed");
    expect(md).toContain("no-forbidden-framing");
    expect(md).toContain("original-unmodified");
    // Passing checks are not listed under "Failed checks".
    const failedSection = md.split("## All checks")[0];
    expect(failedSection).not.toContain("- **clone-exists**");

    const entries = await readdir(dir);
    expect(entries).toHaveLength(1);
  });
});
