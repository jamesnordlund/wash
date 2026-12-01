import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "packages", "pi");
const previewGraph = {
  pi: ["command.js", "native-context.js", "session.js"],
};
const candidateGraph = {
  ...previewGraph,
  pi: [...previewGraph.pi, "publish.js"],
  "private-state": ["git.js", "index.js"],
  "wash-audit": ["index.js"],
};

function fileIdentity(info, artifact) {
  assert(info.isFile(), `bundle: non-regular artifact ${artifact}`);
  return [info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(
    ":",
  );
}

async function readStableRegularFile(path, artifact) {
  const pathBefore = await lstat(path, { bigint: true });
  const identityBefore = fileIdentity(pathBefore, artifact);
  const handle = await open(path, "r");
  try {
    const handleBefore = await handle.stat({ bigint: true });
    assert.equal(
      fileIdentity(handleBefore, artifact),
      identityBefore,
      `bundle: artifact identity changed before read ${artifact}`,
    );
    const bytes = await handle.readFile();
    const handleAfter = await handle.stat({ bigint: true });
    const pathAfter = await lstat(path, { bigint: true });
    const identityAfter = fileIdentity(handleAfter, artifact);
    assert.equal(
      identityAfter,
      identityBefore,
      `bundle: artifact changed while reading ${artifact}`,
    );
    assert.equal(
      fileIdentity(pathAfter, artifact),
      identityAfter,
      `bundle: artifact identity changed after read ${artifact}`,
    );
    return { bytes, identity: identityAfter };
  } finally {
    await handle.close();
  }
}

async function build(bundle, scratch, candidate) {
  // tsc emits modules reached through type-only imports. Emit off-package, then
  // copy only the runtime graph; a release destination never contains the writer.
  const emitted = await mkdtemp(join(scratch, ".pi-emit-"));
  try {
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/typescript/bin/tsc"),
        "-p",
        join(source, "tsconfig.json"),
        "--outDir",
        emitted,
      ],
      { cwd: root, stdio: "inherit" },
    );
    if (!candidate) await rm(bundle, { recursive: true, force: true });
    await mkdir(bundle);
    const graph = candidate ? candidateGraph : previewGraph;
    const runtime = join(bundle, "runtime");
    await mkdir(runtime);
    for (const [dir, files] of Object.entries(graph)) {
      const path = join(runtime, dir);
      await mkdir(path);
      for (const file of files) await copyFile(join(emitted, dir, file), join(path, file));
      assert.deepEqual((await readdir(path)).sort(), [...files].sort());
    }
    assert.deepEqual((await readdir(runtime)).sort(), Object.keys(graph).sort());
    await import(pathToFileURL(join(runtime, "pi/command.js")).href);
    if (candidate) await import(pathToFileURL(join(runtime, "pi/publish.js")).href);
    else {
      const session = await import(pathToFileURL(join(runtime, "pi/session.js")).href);
      assert.deepEqual(Object.keys(session).sort(), ["sessionReadback", "snapshotSession"]);
    }
    for (const name of ["package.json", "extension.ts", "review-ui.ts"])
      await copyFile(join(source, name), join(bundle, name));
    await copyFile(join(root, "LICENSE"), join(bundle, "LICENSE"));
    await mkdir(join(bundle, "schemas"));
    await copyFile(
      join(root, "schemas/wash-audit.v2.schema.json"),
      join(bundle, "schemas/wash-audit.v2.schema.json"),
    );
  } finally {
    await rm(emitted, { recursive: true, force: true });
  }
}

// Only the synthetic smoke driver requests this separate, fresh scratch output.
export async function buildPiCandidate(smokeRoot) {
  const bundle = join(smokeRoot, "candidate-bundle");
  await build(bundle, smokeRoot, true);
  return bundle;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error("Usage: node scripts/build-pi.mjs");
  const sourceCommit = execFileSync(
    "git",
    ["--no-optional-locks", "rev-parse", "--verify", "HEAD"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  assert.match(sourceCommit, /^[0-9a-f]{40}$/);
  const sourceStatus = execFileSync(
    "git",
    ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
    { cwd: root },
  );
  const parent = join(root, "build");
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, ".pi-stage-"));
  const stagedBundle = join(staging, "pi");
  const bundle = join(parent, "pi");
  try {
    await build(stagedBundle, staging, false);
    const metadata = JSON.parse(await readFile(join(stagedBundle, "package.json"), "utf8"));
    const rootMetadata = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.equal(metadata.version, rootMetadata.version);
    assert.equal(metadata.engines.node, rootMetadata.engines.node);
    assert.deepEqual(metadata.peerDependencies, {
      "@earendil-works/pi-coding-agent": "1.6.0",
    });
    const manifest = {
      artifact_kind: "pi-extension",
      name: metadata.name,
      version: metadata.version,
      node: metadata.engines.node,
      profile: "pi-1.6.0-macos-operator-tui",
      source_commit: sourceCommit,
      source_dirty: sourceStatus.length !== 0,
      peer_dependencies: metadata.peerDependencies,
    };
    await writeFile(
      join(stagedBundle, "bundle.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    const expected = [
      "LICENSE",
      "bundle.json",
      "extension.ts",
      "package.json",
      "review-ui.ts",
      "runtime/pi/command.js",
      "runtime/pi/native-context.js",
      "runtime/pi/session.js",
      "schemas/wash-audit.v2.schema.json",
    ];
    const directories = new Set(
      expected.flatMap((artifact) => {
        const parts = artifact.split("/");
        return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
      }),
    );
    const files = new Map();
    for (const entry of await readdir(stagedBundle, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const artifact = relative(stagedBundle, path).split(sep).join("/");
      const info = await lstat(path, { bigint: true });
      if (info.isDirectory()) {
        assert(directories.has(artifact), `bundle: unexpected artifact directory ${artifact}`);
        continue;
      }
      fileIdentity(info, artifact);
      files.set(artifact, path);
    }
    const artifacts = [...files.keys()].sort();
    assert.deepEqual(artifacts, expected, "bundle: incomplete Pi artifact inventory");
    const checksumLines = [];
    const digests = new Map();
    const identities = new Map();
    for (const artifact of artifacts) {
      const { bytes, identity } = await readStableRegularFile(files.get(artifact), artifact);
      const digest = createHash("sha256").update(bytes).digest("hex");
      digests.set(artifact, digest);
      identities.set(artifact, identity);
      checksumLines.push(`${digest}  ${artifact}`);
    }
    const checksumText = `${checksumLines.join("\n")}\n`;
    await writeFile(join(stagedBundle, "SHA256SUMS"), checksumText, "utf8");

    const finalExpected = [...expected, "SHA256SUMS"].sort();
    const finalFiles = new Map();
    for (const entry of await readdir(stagedBundle, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const artifact = relative(stagedBundle, path).split(sep).join("/");
      const info = await lstat(path, { bigint: true });
      if (info.isDirectory()) {
        assert(directories.has(artifact), `bundle: unexpected artifact directory ${artifact}`);
        continue;
      }
      fileIdentity(info, artifact);
      finalFiles.set(artifact, path);
    }
    assert.deepEqual(
      [...finalFiles.keys()].sort(),
      finalExpected,
      "bundle: Pi artifact inventory changed after checksum",
    );
    for (const artifact of artifacts) {
      const { bytes, identity } = await readStableRegularFile(finalFiles.get(artifact), artifact);
      assert.equal(
        identity,
        identities.get(artifact),
        `bundle: artifact identity changed after checksum ${artifact}`,
      );
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        digests.get(artifact),
        `bundle: artifact bytes changed after checksum ${artifact}`,
      );
    }
    assert.equal(
      (await readStableRegularFile(finalFiles.get("SHA256SUMS"), "SHA256SUMS")).bytes.toString(
        "utf8",
      ),
      checksumText,
    );

    assert.equal(
      execFileSync("git", ["--no-optional-locks", "rev-parse", "--verify", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim(),
      sourceCommit,
      "Pi source HEAD changed during build",
    );
    assert.deepEqual(
      execFileSync(
        "git",
        ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
        { cwd: root },
      ),
      sourceStatus,
      "Pi source status changed during build",
    );

    const previous = join(staging, "previous-pi");
    let replaced = false;
    try {
      await rename(bundle, previous);
      replaced = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    try {
      await rename(stagedBundle, bundle);
    } catch (error) {
      if (replaced) await rename(previous, bundle);
      throw error;
    }
    if (replaced) await rm(previous, { recursive: true, force: true });
    process.stdout.write(`${relative(root, bundle).split(sep).join("/")}\n`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
