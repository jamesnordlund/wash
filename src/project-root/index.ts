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
  sessionRoots: string[];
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

function gitTopLevel(cwd: string): Promise<{ root: string; invocationRoot: string } | null> {
  return new Promise((resolveResult) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel", "--show-prefix"],
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolveResult(null);
          return;
        }
        const lines = stdout
          .toString()
          .replace(/\r?\n$/, "")
          .split(/\r?\n/);
        const root = lines[0]?.trim();
        if (!root) {
          resolveResult(null);
          return;
        }
        let invocationRoot = cwd;
        const invocationDepth = (lines[1] ?? "").split("/").filter(Boolean).length;
        for (let depth = 0; depth < invocationDepth; depth++) {
          invocationRoot = dirname(invocationRoot);
        }
        resolveResult({ root, invocationRoot });
      },
    );
  });
}

async function equivalentRootSpellings(root: string, candidates: string[]): Promise<string[]> {
  const spellings = new Set([root]);
  for (const candidate of candidates) {
    if (spellings.has(candidate)) continue;
    if ((await canonicalDirectory(candidate)) === root) spellings.add(candidate);
  }
  return [...spellings];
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
): Promise<{ cwd: string; root: string; sessionRoots: string[] } | null> {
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
    if (gitRoot === null) {
      return {
        cwd,
        root: cwd,
        sessionRoots: await equivalentRootSpellings(cwd, [candidate]),
      };
    }
    const root = await canonicalDirectory(gitRoot.root);
    if (root !== null) {
      return {
        cwd,
        root,
        sessionRoots: await equivalentRootSpellings(root, [
          gitRoot.root,
          gitRoot.invocationRoot,
          candidate,
        ]),
      };
    }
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
    const explicitRoot = resolve(input.invocationCwd, input.explicitRoot);
    const root = await canonicalDirectory(explicitRoot);
    if (root === null) {
      throw new UsageError(`--project-root is not an existing directory: ${input.explicitRoot}`);
    }
    input.logger.info(`project-root: ${root} (explicit)`);
    return {
      root,
      source: "explicit",
      transcriptCwd: null,
      sessionRoots: await equivalentRootSpellings(root, [explicitRoot]),
    };
  }

  const transcript = await validatedTranscriptRoot(
    input.transcript,
    input.sourcePath,
    input.homeDir,
  );
  if (transcript !== null) {
    input.logger.info(`project-root: ${transcript.root} (validated transcript cwd)`);
    return {
      root: transcript.root,
      source: "transcript",
      transcriptCwd: transcript.cwd,
      sessionRoots: transcript.sessionRoots,
    };
  }

  const gitRoot = await gitTopLevel(input.invocationCwd);
  if (gitRoot !== null) {
    const root = await canonicalDirectory(gitRoot.root);
    if (root !== null) {
      input.logger.info(`project-root: ${root} (git top-level)`);
      return {
        root,
        source: "git",
        transcriptCwd: null,
        sessionRoots: await equivalentRootSpellings(root, [gitRoot.root, gitRoot.invocationRoot]),
      };
    }
  }

  const root = await canonicalDirectory(input.invocationCwd);
  if (root === null) {
    throw new UsageError(`invocation directory is unavailable: ${input.invocationCwd}`);
  }
  input.logger.warn(`project-root: ${root} (canonical invocation fallback; no Git root)`);
  return {
    root,
    source: "invocation",
    transcriptCwd: null,
    sessionRoots: await equivalentRootSpellings(root, [input.invocationCwd]),
  };
}
