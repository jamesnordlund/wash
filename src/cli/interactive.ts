import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, parse } from "node:path";

export function executable(host: "claude" | "codex"): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    // A Windows path rooted on the current drive still depends on the workspace.
    if (!isAbsolute(dir) || (process.platform === "win32" && parse(dir).root.length === 1))
      continue;
    const file = join(dir, process.platform === "win32" ? host + ".exe" : host);
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not an executable on this PATH entry.
    }
  }
  throw new Error(host + " CLI unavailable");
}

export async function handover(
  cli: string,
  argv: string[],
  dir: string,
  signal: AbortSignal,
): Promise<"unsent" | "uncertain"> {
  if (signal.aborted) return "unsent";
  let started = false;
  try {
    const child = spawn(cli, argv, { cwd: dir, stdio: "inherit" });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    await new Promise<void>((resolve) => {
      child.once("spawn", () => {
        started = true;
      });
      child.on("error", () => {
        process.exitCode = 1;
        if (!started) resolve();
      });
      child.once("close", (code) => {
        if (code !== 0 || signal.aborted) process.exitCode = 1;
        resolve();
      });
    });
    signal.removeEventListener("abort", stop);
  } catch {
    process.exitCode = 1;
  }
  return started ? "uncertain" : "unsent";
}
