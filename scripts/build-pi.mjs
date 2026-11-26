import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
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
  const parent = join(root, "build");
  await mkdir(parent, { recursive: true });
  const bundle = join(parent, "pi");
  await build(bundle, parent, false);
  process.stdout.write(`${bundle}\n`);
}
