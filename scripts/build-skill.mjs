import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourceSkill = join(root, ".claude", "skills", "wash");
const runtimeSource = join(root, "dist");
const bundleRoot = join(root, "build", "skill", "wash");

function git(args) {
  return execFileSync("git", ["--no-optional-locks", ...args], { cwd: root, stdio: "pipe" });
}

function sourceSnapshot() {
  const head = git(["rev-parse", "--verify", "HEAD"]).toString("latin1");
  if (!/^[0-9a-f]{40}\n$/.test(head)) throw new Error();
  const status = git(["status", "--porcelain=v1", "--untracked-files=all", "-z"]);
  if (status.length !== 0 && status.at(-1) !== 0) throw new Error();
  return { head: head.slice(0, -1), status };
}

async function filesBelow(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesBelow(path)));
    else if (entry.isFile()) files.push(path);
    else throw new Error();
  }
  return files;
}

async function stageBundle(bundle, source) {
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  // This is the entire installed runtime. Do not copy dist/ recursively or use
  // barrels: the checkout still compiles legacy regression/evaluation modules.
  const sources = new Map([
    ["SKILL.md", join(sourceSkill, "SKILL.md")],
    ["scripts/run.mjs", join(sourceSkill, "scripts", "run.mjs")],
    ["LICENSE", join(root, "LICENSE")],
    ["runtime/cli/bin.js", join(runtimeSource, "cli", "bin.js")],
    [
      "runtime/session-discovery/preview.js",
      join(runtimeSource, "session-discovery", "preview.js"),
    ],
  ]);
  for (const [path, input] of sources) {
    const target = join(bundle, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o755 });
    await cp(input, target);
  }

  const runtimePackage = {
    name: "wash-skill-runtime",
    version: packageJson.version,
    private: true,
    type: "module",
    engines: { node: packageJson.engines.node },
  };
  await writeFile(join(bundle, "package.json"), `${JSON.stringify(runtimePackage, null, 2)}\n`);

  const bundleManifest = {
    artifact_kind: "claude-code-skill",
    name: "wash",
    version: packageJson.version,
    node: packageJson.engines.node,
    profile: "preview-only",
    source_commit: source.head,
    source_dirty: source.status.length !== 0,
  };
  await writeFile(join(bundle, "bundle.json"), `${JSON.stringify(bundleManifest, null, 2)}\n`);

  const allowedExact = new Set([...sources.keys(), "bundle.json", "package.json"]);
  const files = await filesBelow(bundle);
  if (files.length !== allowedExact.size) throw new Error();
  const checksumLines = [];
  for (const path of files.sort()) {
    const rel = relative(bundle, path).split(sep).join("/");
    if (!allowedExact.has(rel)) throw new Error();
    const digest = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
    checksumLines.push(`${digest}  ${rel}`);
  }
  await writeFile(join(bundle, "SHA256SUMS"), `${checksumLines.join("\n")}\n`);
}

let diagnostic = "source verification failed at build start";
try {
  const source = sourceSnapshot();
  diagnostic = "compilation failed";
  execFileSync(process.execPath, [join(root, "scripts/clean.mjs"), "dist"], {
    cwd: root,
    stdio: "ignore",
  });
  execFileSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"],
    { cwd: root, stdio: "ignore" },
  );

  diagnostic = "staging failed";
  const parent = dirname(bundleRoot);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, ".wash-stage-"));
  const bundle = join(staging, "wash");
  const previous = join(staging, "previous-wash");
  let parked = false;
  try {
    await stageBundle(bundle, source);
    diagnostic = "source verification failed at build end";
    const final = sourceSnapshot();
    if (source.head !== final.head || !source.status.equals(final.status)) {
      diagnostic = "source changed during build";
      throw new Error();
    }

    diagnostic = "promotion failed";
    try {
      await rename(bundleRoot, previous);
      parked = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    try {
      await rename(bundle, bundleRoot);
    } catch (error) {
      if (parked) {
        await rename(previous, bundleRoot);
        parked = false;
      }
      throw error;
    }
  } catch (error) {
    // If rollback also failed, discard the candidate but keep the only predecessor.
    await rm(parked ? bundle : staging, { recursive: true, force: true });
    throw error;
  }

  try {
    await rm(staging, { recursive: true, force: true });
  } catch {
    process.stderr.write("bundle: warning: post-promotion cleanup failed\n");
  }
  process.stdout.write(`${bundleRoot}\n`);
} catch {
  process.stderr.write(`bundle: ${diagnostic}\n`);
  process.exitCode = 1;
}
