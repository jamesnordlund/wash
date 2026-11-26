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
// This is the entire installed runtime. Do not copy dist/ recursively or use
// barrels: the checkout still compiles legacy regression/evaluation modules.
const sources = new Map([
  ["SKILL.md", join(sourceSkill, "SKILL.md")],
  ["scripts/run.mjs", join(sourceSkill, "scripts", "run.mjs")],
  ["LICENSE", join(root, "LICENSE")],
  ["runtime/cli/bin.js", join(runtimeSource, "cli", "bin.js")],
  ["runtime/session-discovery/preview.js", join(runtimeSource, "session-discovery", "preview.js")],
]);
await rm(bundleRoot, { recursive: true, force: true });
for (const [path, source] of sources) {
  const target = join(bundleRoot, path);
  await mkdir(dirname(target), { recursive: true, mode: 0o755 });
  await cp(source, target);
}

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
    return execFileSync("git", ["--no-optional-locks", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  } catch {
    return fallback;
  }
}

const bundleManifest = {
  artifact_kind: "claude-code-skill",
  name: "wash",
  version: packageJson.version,
  node: packageJson.engines.node,
  profile: "preview-only",
  source_commit: git(["rev-parse", "HEAD"], null),
  source_dirty: git(["status", "--porcelain"], "unknown") !== "",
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
    else throw new Error(`bundle: non-regular artifact ${path}`);
  }
  return files;
}

const allowedExact = new Set([...sources.keys(), "bundle.json", "package.json"]);
const files = await filesBelow(bundleRoot);
for (const path of files) {
  const rel = relative(bundleRoot, path).split(sep).join("/");
  if (!allowedExact.has(rel)) {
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
