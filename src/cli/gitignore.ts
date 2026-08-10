import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Logger } from "../core/index.js";

const DEFAULT_PATTERN = ".claude/washes/";

function normalizePattern(pattern: string): string {
  return pattern.replace(/^\/+/, "").replace(/\/+$/, "");
}

function alreadyCovered(content: string, pattern: string): boolean {
  const wanted = normalizePattern(pattern);
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("!"))
    .some((line) => {
      const existing = normalizePattern(line);
      return wanted === existing || wanted.startsWith(`${existing}/`);
    });
}

async function outputPattern(cwd: string, outputDir: string): Promise<string> {
  const target = resolve(cwd, outputDir);
  const suffix: string[] = [];
  let existing = target;
  let canonicalExisting: string;
  for (;;) {
    try {
      canonicalExisting = await realpath(existing);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(existing);
      if (parent === existing) throw error;
      suffix.unshift(basename(existing));
      existing = parent;
    }
  }
  const canonicalCwd = await realpath(cwd);
  const canonicalTarget = resolve(canonicalExisting, ...suffix);
  const rel = relative(canonicalCwd, canonicalTarget);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("manifest output directory must be a child of the working directory");
  }
  return `${rel.split(sep).join("/")}/`;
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
  outputDir = DEFAULT_PATTERN,
): Promise<void> {
  const path = join(cwd, ".gitignore");
  let content = "";
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const patterns = [...new Set([
    DEFAULT_PATTERN,
    await outputPattern(cwd, outputDir),
  ])].filter((pattern) => !alreadyCovered(content, pattern));
  if (patterns.length === 0) return;

  const prefix =
    content.length > 0 && !content.endsWith("\n") ? "\n" : "";
  await writeFile(path, `${content}${prefix}${patterns.join("\n")}\n`, "utf8");
  logger.warn(
    `cli: added ${patterns.map((pattern) => `"${pattern}"`).join(", ")} to .gitignore (transcripts/manifests may contain secrets)`,
  );
}
