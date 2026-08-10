import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock } from "../core/index.js";
import type { ValidationReport } from "./index.js";

function washTimestamp(now: Date): string {
  return now.toISOString().slice(0, 19).replace(/:/g, "-") + "Z";
}

/**
 * Write `<TS>Z-wash-error.md` naming every failed check. Written only
 * when the validation gate fails; the clone is never exposed as resumable.
 */
export async function writeErrorReport(
  report: ValidationReport,
  outDir: string,
  deps: { clock: Clock },
): Promise<string> {
  const path = join(outDir, `${washTimestamp(deps.clock.now())}-wash-error.md`);
  const failed = report.checks.filter((c) => !c.ok);

  const lines = [
    "# Wash validation failed",
    "",
    "The whitewashed clone did not pass validation and was **not** exposed as a",
    "resumable session. No resume command is offered.",
    "",
    "## Failed checks",
    "",
    ...failed.map((c) => `- **${c.id}**: ${c.detail}`),
    "",
    "## All checks",
    "",
    ...report.checks.map((c) => `- ${c.ok ? "ok" : "FAIL"} — ${c.id}: ${c.detail}`),
    "",
  ];

  await mkdir(outDir, { recursive: true, mode: 0o700 });
  await writeFile(path, lines.join("\n"), {
    encoding: "utf8",
    mode: 0o600,
  });
  return path;
}
