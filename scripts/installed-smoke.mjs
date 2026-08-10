import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const work = await mkdtemp(join(tmpdir(), "wash-pack-smoke-"));
try {
  const npmEnv = {
    ...process.env,
    npm_config_cache: join(work, "npm-cache"),
  };
  const filename = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", work],
    { cwd: root, encoding: "utf8", env: npmEnv },
  ).trim().split(/\r?\n/).at(-1);
  if (!filename) throw new Error("npm pack did not return a tarball filename");
  const tarball = join(work, filename);
  const consumer = join(work, "consumer");
  await writeFile(join(work, ".npmrc"), "audit=false\nfund=false\n");
  await mkdir(consumer);
  await writeFile(join(consumer, "package.json"), '{"private":true}\n');
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball],
    { cwd: consumer, stdio: "pipe", env: npmEnv },
  );
  const bin = join(
    consumer,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "wash-session.cmd" : "wash-session",
  );
  const version = execFileSync(bin, ["--version"], {
    cwd: consumer,
    encoding: "utf8",
  }).trim();
  if (version !== "0.1.1") {
    throw new Error(`installed CLI returned unexpected version: ${version}`);
  }
  process.stdout.write(`installed tarball smoke passed (${version})\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
