import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/index.js";

const PATTERN = ".claude/washes/";

function alreadyCovered(content: string): boolean {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some(
      (line) =>
        line === PATTERN ||
        line === ".claude/washes" ||
        line === ".claude/" ||
        line === ".claude",
    );
}

/**
 * Guarded append: ensure `.claude/washes/` is gitignored.
 * A no-op when the pattern (or a covering `.claude/` entry) is already present.
 * Transcripts and manifests may contain secrets, so this hygiene is applied with
 * a user notice on first write.
 */
export async function ensureGitignore(
  cwd: string,
  logger: Logger,
): Promise<void> {
  const path = join(cwd, ".gitignore");
  let content = "";
  try {
    content = await readFile(path, "utf8");
  } catch {
    content = "";
  }

  if (alreadyCovered(content)) {
    return;
  }

  const prefix =
    content.length > 0 && !content.endsWith("\n") ? "\n" : "";
  await writeFile(path, `${content}${prefix}${PATTERN}\n`, "utf8");
  logger.warn(
    `cli: added "${PATTERN}" to .gitignore (transcripts/manifests may contain secrets)`,
  );
}
