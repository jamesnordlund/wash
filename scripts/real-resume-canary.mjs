import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolveProjectSessionDir } from "../dist/session-discovery/index.js";

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${command} timed out after 120 seconds`));
    }, 120_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      if (options.reviewPrompts) {
        if (text.includes("Boundary [")) child.stdin.write("\n");
        if (text.includes("Claim ")) child.stdin.write("\n");
        if (text.includes("Publish this reviewed wash?")) child.stdin.write("y\n");
      }
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (options.reviewPrompts) child.stdin.write(options.stdin ?? "");
    else child.stdin.end(options.stdin ?? "");
  });
}

function schemaSummary(text) {
  return text
    .trim()
    .split("\n")
    .map((line, index) => {
      const record = JSON.parse(line);
      const message =
        record.message && typeof record.message === "object"
          ? Object.keys(record.message).sort()
          : null;
      return {
        index,
        type: record.type ?? null,
        subtype: record.subtype ?? null,
        keys: Object.keys(record).sort(),
        message_keys: message,
      };
    });
}

const project = await realpath(await mkdtemp(join(tmpdir(), "wash-real-canary-")));
let sessionDir = null;
try {
  await mkdir(join(project, ".git"));
  const sourceSessionId = randomUUID();
  const source = await run(
    "claude",
    [
      "--safe-mode",
      "--session-id",
      sourceSessionId,
      "-p",
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-chrome",
      "--max-turns",
      "1",
      "--output-format",
      "json",
      "Create a session compatibility fixture. Reply only: compatibility source ready.",
    ],
    { cwd: project },
  );
  if (source.code !== 0) throw new Error(`source session failed: ${source.stderr}`);

  sessionDir = resolveProjectSessionDir(project, homedir());
  const sourcePath = join(sessionDir, `${sourceSessionId}.jsonl`);
  const sourceText = await readFile(sourcePath, "utf8");

  const washed = await run(
    process.execPath,
    [
      join(process.cwd(), "dist", "cli", "bin.js"),
      "--input",
      sourcePath,
      "--heuristics-only",
      "--force",
      "--turn",
      "1",
      "--resume-smoke-test",
    ],
    {
      cwd: project,
      reviewPrompts: true,
    },
  );
  if (washed.code !== 0) {
    throw new Error(
      `wash/resume canary failed (${washed.code}): ${washed.stderr}\n` +
        `source schema summary: ${JSON.stringify(schemaSummary(sourceText), null, 2)}`,
    );
  }
  if (!/^claude --resume [0-9a-f-]+$/m.test(washed.stdout)) {
    throw new Error(`wash did not return a resume command: ${washed.stdout}`);
  }
  process.stdout.write("real Claude Code wash/resume canary passed\n");
} finally {
  await rm(project, { recursive: true, force: true });
  if (sessionDir) await rm(sessionDir, { recursive: true, force: true });
}
