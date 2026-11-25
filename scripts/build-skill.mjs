import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceSkill = join(root, ".claude", "skills", "wash");
const runtimeSource = join(root, "dist");
const bundleRoot = join(root, "build", "skill", "wash");

const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const compatibility = JSON.parse(
  await readFile(join(root, "tests", "fixtures", "compatibility", "matrix.json"), "utf8"),
);

await rm(bundleRoot, { recursive: true, force: true });
await mkdir(bundleRoot, { recursive: true, mode: 0o755 });
await cp(sourceSkill, bundleRoot, { recursive: true });
await cp(join(root, "LICENSE"), join(bundleRoot, "LICENSE"));
await mkdir(join(bundleRoot, "schemas"), { recursive: true, mode: 0o755 });
await cp(
  join(root, "schemas", "wash-manifest.v0.3.schema.json"),
  join(bundleRoot, "schemas", "wash-manifest.v0.3.schema.json"),
);

async function copyRuntime(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const source = join(directory, entry.name);
    const rel = relative(runtimeSource, source);
    const target = join(bundleRoot, "runtime", rel);
    if (entry.isDirectory()) {
      await mkdir(target, { recursive: true, mode: 0o755 });
      await copyRuntime(source);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      await cp(source, target);
    }
  }
}

await copyRuntime(runtimeSource);

const runtimePackage = {
  name: "wash-skill-runtime",
  version: packageJson.version,
  private: true,
  type: "module",
  engines: { node: packageJson.engines.node },
};
await writeFile(
  join(bundleRoot, "package.json"),
  `${JSON.stringify(runtimePackage, null, 2)}\n`,
  "utf8",
);

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

const bundleManifest = {
  artifact_kind: "claude-code-skill",
  name: "wash",
  version: packageJson.version,
  node: packageJson.engines.node,
  manifest_schema: "0.3",
  manifest_schema_file: "schemas/wash-manifest.v0.3.schema.json",
  source_commit: git(["rev-parse", "HEAD"], null),
  source_dirty: git(["status", "--porcelain"], "unknown") !== "",
  tested_claude_versions: compatibility.fixtures.map((fixture) => fixture.claude_code_version),
};
await writeFile(
  join(bundleRoot, "bundle.json"),
  `${JSON.stringify(bundleManifest, null, 2)}\n`,
  "utf8",
);

async function filesBelow(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesBelow(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const allowedExact = new Set([
  "SKILL.md",
  "LICENSE",
  "bundle.json",
  "package.json",
  "schemas/wash-manifest.v0.3.schema.json",
  "scripts/run.mjs",
]);
const files = await filesBelow(bundleRoot);
for (const path of files) {
  const rel = relative(bundleRoot, path).split(sep).join("/");
  if (!allowedExact.has(rel) && !(rel.startsWith("runtime/") && rel.endsWith(".js"))) {
    throw new Error(`bundle: unexpected artifact ${rel}`);
  }
}

const checksumLines = [];
for (const path of files.sort()) {
  const rel = relative(bundleRoot, path).split(sep).join("/");
  const bytes = await readFile(path);
  const digest = createHash("sha256").update(bytes).digest("hex");
  checksumLines.push(`${digest}  ${rel}`);
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`bundle: ${rel} is not a regular file`);
}
await writeFile(join(bundleRoot, "SHA256SUMS"), `${checksumLines.join("\n")}\n`, "utf8");

process.stdout.write(`${bundleRoot}\n`);
