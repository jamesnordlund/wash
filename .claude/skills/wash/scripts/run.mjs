#!/usr/bin/env node
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(scriptDir, "..");
const candidates = [
  join(skillDir, "runtime", "cli", "bin.js"),
  resolve(skillDir, "..", "..", "..", "dist", "cli", "bin.js"),
];

let runtime = null;
for (const candidate of candidates) {
  try {
    await access(candidate, constants.R_OK);
    runtime = candidate;
    break;
  } catch {
    // Try the next supported layout.
  }
}

if (runtime === null) {
  process.stderr.write("wash: runtime is missing; rebuild the skill with `npm run bundle`\n");
  process.exitCode = 1;
} else {
  const child = spawn(process.execPath, [runtime, ...process.argv.slice(2)], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });
  child.on("error", (error) => {
    process.stderr.write(`wash: could not start runtime: ${error.message}\n`);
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
