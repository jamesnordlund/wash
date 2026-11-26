import { execFileSync } from "node:child_process";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { directory, installTransaction, protectDirectory } from "./install-transaction.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "build", "skill", "wash");
let scope = "personal";
let force = false;
const recover = process.argv[2] === "recover";
const build = process.argv[2] === "--build";
let projectDir = process.env.INIT_CWD ?? process.cwd();

for (let index = recover || build ? 3 : 2; index < process.argv.length; index++) {
  const arg = process.argv[index];
  if (arg === "--force" && !recover) {
    force = true;
  } else if (arg === "--scope") {
    const value = process.argv[++index];
    if (value !== "personal" && value !== "project") {
      throw new Error("install-skill: --scope must be personal or project");
    }
    scope = value;
  } else if (arg === "--project-dir") {
    const value = process.argv[++index];
    if (!value) throw new Error("install-skill: --project-dir requires a value");
    projectDir = resolve(value);
  } else {
    throw new Error(`install-skill: unknown argument ${JSON.stringify(arg)}`);
  }
}

async function ensureDirectory(path, mode) {
  try {
    await mkdir(path, { mode });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = await directory(path);
  if (info === null) throw new Error(`directory disappeared: ${path}`);
  return info;
}

const requestedBase = resolve(scope === "personal" ? homedir() : projectDir);

async function preflight() {
  const baseInfo = await directory(requestedBase);
  if (!baseInfo)
    throw new Error(
      `${scope === "project" ? "project" : "home"} directory does not exist: ${requestedBase}`,
    );
  const canonicalBase = await realpath(requestedBase);
  if (canonicalBase === (await realpath(root))) {
    throw new Error(
      "refusing the repository checkout target; install outside the checkout with --scope personal or --scope project --project-dir <outside-checkout>",
    );
  }
  if (process.platform !== "darwin") {
    if (process.platform === "win32")
      throw new Error("safe installer unavailable on Windows; privacy cannot be verified");
    throw new Error("safe installer unavailable on this platform; local macOS APFS is required");
  }
  const target = join(canonicalBase, ".claude", "skills", "wash");
  const skills = dirname(target);
  const claude = dirname(skills);
  const support = join(claude, ".wash-install");
  const claudeInfo = await directory(claude);
  const skillsInfo = claudeInfo && (await directory(skills));
  const supportInfo = claudeInfo && (await directory(support));
  const activeInfo = skillsInfo && (await directory(target));
  protectDirectory(canonicalBase, baseInfo, 0o022n, !claudeInfo);
  if (claudeInfo) protectDirectory(claude, claudeInfo, 0o022n, !skillsInfo || !supportInfo);
  if (skillsInfo) protectDirectory(skills, skillsInfo);
  if (supportInfo) protectDirectory(support, supportInfo, 0o077n);
  const parentInfo = claudeInfo ?? baseInfo;
  if ((supportInfo ?? parentInfo).dev !== (skillsInfo ?? parentInfo).dev)
    throw new Error(`${support} must be on the skills filesystem`);
  if (activeInfo) {
    protectDirectory(target, activeInfo);
    if (activeInfo.dev !== skillsInfo.dev)
      throw new Error(`${target} must be on the skills filesystem`);
  }
  return { target, skills, claude, support, baseInfo, claudeInfo, skillsInfo, supportInfo };
}

async function main() {
  if (build && process.platform !== "darwin") {
    process.stderr.write(
      "install:skill preflight: run this command on macOS with the install destination on a local APFS volume.\n",
    );
    process.exitCode = 1;
    return;
  }
  let destination = await preflight();
  if (build) {
    const npm = process.env.npm_execpath;
    if (!npm || !isAbsolute(npm)) throw new Error("run --build through npm run install:skill");
    execFileSync(process.execPath, [npm, "run", "bundle"], { cwd: root, stdio: "inherit" });
    const checked = await preflight();
    if (
      checked.target !== destination.target ||
      checked.baseInfo.dev !== destination.baseInfo.dev ||
      checked.baseInfo.ino !== destination.baseInfo.ino
    )
      throw new Error("selected install destination changed during bundling");
    destination = checked;
  }
  const { target, skills, claude, support, claudeInfo } = destination;
  let { skillsInfo, supportInfo } = destination;
  if (recover && !supportInfo) {
    if (skillsInfo) await directory(target);
    return `no interrupted installation at ${target}`;
  }
  if (recover && !skillsInfo) throw new Error(`missing skills directory for recovery: ${skills}`);
  if (!claudeInfo) {
    protectDirectory(claude, await ensureDirectory(claude, 0o755));
  }
  if (!skillsInfo) {
    skillsInfo = await ensureDirectory(skills, 0o755);
    protectDirectory(skills, skillsInfo);
  }
  supportInfo ??= await ensureDirectory(support, 0o700);
  protectDirectory(support, supportInfo, 0o077n);
  if (supportInfo.dev !== skillsInfo.dev)
    throw new Error(`${support} must be on the skills filesystem`);
  if ((await readdir(skills)).some((name) => /^wash\.backup-.+/.test(name))) {
    process.stderr.write(
      `install-skill: historical wash.backup-* entries in ${skills}; manually move them outside skill discovery or remove them before relying on the updated skill.\n`,
    );
  }
  return (
    (await installTransaction({
      scope,
      target,
      skillsInfo,
      support,
      supportInfo,
      source,
      force,
      recover,
    })) ?? `no interrupted installation at ${target}`
  );
}

try {
  const result = await main();
  if (result !== undefined) process.stdout.write(`${result}\n`);
} catch (error) {
  process.stderr.write(`install-skill (${scope}, ${requestedBase}): ${error.message}\n`);
  process.exitCode = 1;
}
