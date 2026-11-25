import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Logger } from "../core/index.js";
import { UsageError } from "../core/index.js";
import { resolveProjectSessionDir } from "../session-discovery/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";

export type ProjectRootSource = "explicit" | "transcript" | "git" | "invocation";

export interface ProjectRootResolution {
  root: string;
  source: ProjectRootSource;
  transcriptCwd: string | null;
}

interface ResolveProjectRootInput {
  explicitRoot: string | null;
  invocationCwd: string;
  sourcePath: string | null;
  transcript: ParsedTranscript | null;
  homeDir: string;
  logger: Logger;
}

const GIT_TIMEOUT_MS = 3000;

async function canonicalDirectory(path: string): Promise<string | null> {
  try {
    const canonical = await realpath(path);
    return (await stat(canonical)).isDirectory() ? canonical : null;
  } catch {
    return null;
  }
}

function gitTopLevel(cwd: string): Promise<string | null> {
  return new Promise((resolveResult) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolveResult(null);
          return;
        }
        resolveResult(stdout.toString().trim() || null);
      },
    );
  });
}

function transcriptCwds(transcript: ParsedTranscript | null): string[] {
  if (transcript === null) return [];
  const values = new Set<string>();
  for (const record of transcript.records) {
    const parsed = record.parsed;
    if (parsed === null || typeof parsed !== "object") continue;
    const cwd = (parsed as { cwd?: unknown }).cwd;
    if (typeof cwd === "string" && cwd.trim().length > 0) values.add(cwd);
  }
  return [...values];
}

async function validatedTranscriptRoot(
  transcript: ParsedTranscript | null,
  sourcePath: string | null,
  homeDir: string,
): Promise<{ cwd: string; root: string } | null> {
  for (const candidate of transcriptCwds(transcript).reverse()) {
    const cwd = await canonicalDirectory(candidate);
    if (cwd === null) continue;
    if (sourcePath !== null) {
      const actualSessionDir = await canonicalDirectory(dirname(sourcePath));
      const expectedSessionDirs = await Promise.all(
        [...new Set([candidate, cwd])].map((path) =>
          canonicalDirectory(resolveProjectSessionDir(path, homeDir)),
        ),
      );
      if (
        actualSessionDir === null ||
        !expectedSessionDirs.some((expected) => expected === actualSessionDir)
      )
        continue;
    }
    const gitRoot = await gitTopLevel(cwd);
    const root = gitRoot === null ? cwd : await canonicalDirectory(gitRoot);
    if (root !== null) return { cwd, root };
  }
  return null;
}

/**
 * Resolve the directory that owns Wash artifacts independently from the cwd used
 * for session discovery. Explicit input wins; otherwise a transcript cwd is used
 * only when it maps back to the selected Claude session directory. Git roots
 * collapse subdirectory invocations, with canonical invocation cwd as the final
 * user-controlled fallback for non-Git projects and synthetic/test sources.
 */
export async function resolveProjectRoot(
  input: ResolveProjectRootInput,
): Promise<ProjectRootResolution> {
  if (input.explicitRoot !== null) {
    const root = await canonicalDirectory(resolve(input.invocationCwd, input.explicitRoot));
    if (root === null) {
      throw new UsageError(`--project-root is not an existing directory: ${input.explicitRoot}`);
    }
    input.logger.info(`project-root: ${root} (explicit)`);
    return { root, source: "explicit", transcriptCwd: null };
  }

  const transcript = await validatedTranscriptRoot(
    input.transcript,
    input.sourcePath,
    input.homeDir,
  );
  if (transcript !== null) {
    input.logger.info(`project-root: ${transcript.root} (validated transcript cwd)`);
    return { root: transcript.root, source: "transcript", transcriptCwd: transcript.cwd };
  }

  const gitRoot = await gitTopLevel(input.invocationCwd);
  if (gitRoot !== null) {
    const root = await canonicalDirectory(gitRoot);
    if (root !== null) {
      input.logger.info(`project-root: ${root} (git top-level)`);
      return { root, source: "git", transcriptCwd: null };
    }
  }

  const root = await canonicalDirectory(input.invocationCwd);
  if (root === null) {
    throw new UsageError(`invocation directory is unavailable: ${input.invocationCwd}`);
  }
  input.logger.warn(`project-root: ${root} (canonical invocation fallback; no Git root)`);
  return { root, source: "invocation", transcriptCwd: null };
}
