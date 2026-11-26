#!/usr/bin/env node
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(scriptDir, "..");
const runtime = join(skillDir, "runtime", "cli", "bin.js");

if (
  !(await access(runtime, constants.R_OK).then(
    () => true,
    () => false,
  ))
) {
  process.stderr.write(
    "wash: preview runtime is missing; install the built skill outside the checkout\n",
  );
  process.exitCode = 1;
} else {
  const child = spawn(process.execPath, [runtime, ...process.argv.slice(2)], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
  child.on("error", () => {
    process.stderr.write("wash: could not start preview runtime\n");
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    if (signal !== null) {
      process.stderr.write(`wash: runtime terminated by ${signal}\n`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = code ?? 1;
  });
}
