#!/usr/bin/env node
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";

function separateState(host: "claude" | "codex", dir: string) {
  const root =
    host === "claude"
      ? (process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")).normalize("NFC")
      : process.env.CODEX_HOME || join(homedir(), ".codex");
  // The SDK joins paths lexically. On POSIX Codex follows symlinks before "..".
  let path = resolve(dir, root);
  if (host === "codex" && sep === "/") path = isAbsolute(root) ? root : `${dir}/${root}`;

  // A clean home may not have a state directory yet. Check its nearest existing ancestor.
  while (!lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path);
    if (parent === path) return false;
    path = parent;
  }
  const delta = relative(realpathSync.native(dir), realpathSync.native(path));
  return isAbsolute(delta) || delta === ".." || delta.startsWith(`..${sep}`);
}

async function main([host, id, ...extra]: string[]): Promise<void> {
  if (
    (host !== "claude" && host !== "codex") ||
    !id ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
    extra.length
  ) {
    process.stderr.write(
      "Usage: node /absolute/Wash/dist/cli/bin.js claude SESSION_UUID\n" +
        "       node /absolute/Wash/dist/cli/bin.js codex THREAD_UUID\n",
    );
    process.exitCode = 1;
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) {
    process.stderr.write("Wash needs a private interactive terminal in the source workspace.\n");
    process.exitCode = 1;
    return;
  }
  const dir = process.cwd();
  if (!separateState(host, dir)) {
    process.stderr.write(
      "Wash needs native state outside the workspace. No fork; correction unsent.\n",
    );
    process.exitCode = 1;
    return;
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
  for (const signal of signals) process.on(signal, cancel);
  try {
    const run =
      host === "claude"
        ? (await import("./claude.js")).washClaude
        : (await import("./codex.js")).washCodex;
    await run(id, dir, stop.signal);
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
}

await main(process.argv.slice(2)).catch(() => {
  process.stderr.write(
    "Wash stopped. Check the workspace and host installation. Inspect native history first; do not resend.\n",
  );
  process.exitCode = 1;
});
