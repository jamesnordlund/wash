import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "build", "skill", "wash");
let scope = "personal";
let force = false;
let projectDir = process.env.INIT_CWD ?? process.cwd();

for (let index = 2; index < process.argv.length; index++) {
  const arg = process.argv[index];
  if (arg === "--force") {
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

const target =
  scope === "personal"
    ? join(homedir(), ".claude", "skills", "wash")
    : join(projectDir, ".claude", "skills", "wash");
const sourceSkill = join(root, ".claude", "skills", "wash");
if (resolve(target) === resolve(sourceSkill)) {
  process.stdout.write(`${sourceSkill} (repository skill already active)\n`);
  process.exit(0);
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

if (scope === "project") {
  let info;
  try {
    info = await stat(projectDir);
  } catch {
    throw new Error(`install-skill: project directory does not exist: ${projectDir}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`install-skill: project path is not a directory: ${projectDir}`);
  }
}

if ((await exists(target)) && !force) {
  throw new Error(`install-skill: ${target} exists; pass --force to replace it safely`);
}

await mkdir(dirname(target), { recursive: true, mode: 0o755 });
const staged = `${target}.staged-${randomUUID()}`;
try {
  await cp(source, staged, { recursive: true });
} catch (error) {
  await rm(staged, { recursive: true, force: true });
  throw error;
}

let backup = null;
if (await exists(target)) {
  backup = `${target}.backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  await rename(target, backup);
}
try {
  await rename(staged, target);
} catch (error) {
  if (backup !== null) await rename(backup, target);
  await rm(staged, { recursive: true, force: true });
  throw error;
}

process.stdout.write(`${target}\n`);
if (backup !== null) process.stdout.write(`previous installation retained at ${backup}\n`);
