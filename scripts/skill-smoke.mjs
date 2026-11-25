import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = join(root, "build", "skill", "wash");

async function filesBelow(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesBelow(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const sums = (await readFile(join(bundle, "SHA256SUMS"), "utf8"))
  .trim()
  .split("\n")
  .map((line) => {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match) throw new Error(`skill smoke: malformed checksum line ${line}`);
    return { digest: match[1], path: match[2] };
  });
for (const expected of sums) {
  const bytes = await readFile(join(bundle, expected.path));
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected.digest) {
    throw new Error(`skill smoke: checksum mismatch for ${expected.path}`);
  }
}

const actualFiles = (await filesBelow(bundle))
  .map((path) => relative(bundle, path).split(sep).join("/"))
  .filter((path) => path !== "SHA256SUMS")
  .sort();
const summedFiles = sums.map((item) => item.path).sort();
if (JSON.stringify(actualFiles) !== JSON.stringify(summedFiles)) {
  throw new Error("skill smoke: checksum manifest does not cover the exact bundle");
}

const skillText = await readFile(join(bundle, "SKILL.md"), "utf8");
if (!skillText.includes("${CLAUDE_SKILL_DIR}/scripts/run.mjs")) {
  throw new Error("skill smoke: SKILL.md does not use the relocatable launcher");
}

const work = await mkdtemp(join(tmpdir(), "wash skill smoke "));
try {
  const installed = join(work, ".claude", "skills", "wash");
  execFileSync(
    process.execPath,
    [join(root, "scripts", "install-skill.mjs"), "--scope", "project", "--project-dir", work],
    { stdio: "pipe" },
  );
  let refusedOverwrite = false;
  try {
    execFileSync(
      process.execPath,
      [join(root, "scripts", "install-skill.mjs"), "--scope", "project", "--project-dir", work],
      { stdio: "pipe" },
    );
  } catch {
    refusedOverwrite = true;
  }
  if (!refusedOverwrite) throw new Error("skill smoke: installer overwrote without --force");
  execFileSync(
    process.execPath,
    [
      join(root, "scripts", "install-skill.mjs"),
      "--scope",
      "project",
      "--project-dir",
      work,
      "--force",
    ],
    { stdio: "pipe" },
  );
  const installEntries = await readdir(join(work, ".claude", "skills"));
  if (!installEntries.some((entry) => entry.startsWith("wash.backup-"))) {
    throw new Error("skill smoke: forced replacement did not retain a backup");
  }
  const launcher = join(installed, "scripts", "run.mjs");
  const version = execFileSync(process.execPath, [launcher, "--version"], {
    cwd: work,
    encoding: "utf8",
  }).trim();
  const manifest = JSON.parse(await readFile(join(installed, "bundle.json"), "utf8"));
  const manifestKeys = Object.keys(manifest).sort();
  const expectedManifestKeys = [
    "artifact_kind",
    "manifest_schema",
    "manifest_schema_file",
    "name",
    "node",
    "source_commit",
    "source_dirty",
    "tested_claude_versions",
    "version",
  ].sort();
  if (JSON.stringify(manifestKeys) !== JSON.stringify(expectedManifestKeys)) {
    throw new Error("skill smoke: bundle manifest surface drifted");
  }
  if (manifest.artifact_kind !== "claude-code-skill" || manifest.name !== "wash") {
    throw new Error("skill smoke: bundle identity is inconsistent");
  }
  if (version !== manifest.version) {
    throw new Error(`skill smoke: launcher returned ${version}, expected ${manifest.version}`);
  }
  const help = execFileSync(process.execPath, [launcher, "--help"], {
    cwd: work,
    encoding: "utf8",
  });
  if (!help.includes("wash-session [subcommand] [flags]")) {
    throw new Error("skill smoke: installed launcher help is unavailable");
  }
  const schemaPath = join(installed, manifest.manifest_schema_file);
  const schemaInfo = await stat(schemaPath);
  if (!schemaInfo.isFile()) throw new Error("skill smoke: manifest schema is missing");
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  if (schema.properties?.version?.const !== manifest.manifest_schema) {
    throw new Error("skill smoke: bundled manifest schema version is inconsistent");
  }
  const packagePath = join(installed, "package.json");
  const packageInfo = await stat(packagePath);
  if (!packageInfo.isFile()) throw new Error("skill smoke: runtime package metadata missing");
  const runtimePackage = JSON.parse(await readFile(packagePath, "utf8"));
  if (
    runtimePackage.version !== manifest.version ||
    runtimePackage.engines?.node !== manifest.node ||
    runtimePackage.private !== true ||
    runtimePackage.type !== "module"
  ) {
    throw new Error("skill smoke: runtime package metadata is inconsistent");
  }
  process.stdout.write(`skill bundle smoke passed (${version})\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
