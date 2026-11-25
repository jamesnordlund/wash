import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const allowed = new Map([
  ["dist", resolve(root, "dist")],
  ["build", resolve(root, "build")],
]);

if (process.argv.length <= 2) {
  throw new Error("clean: expected one or more explicit targets: dist, build");
}

for (const name of process.argv.slice(2)) {
  const target = allowed.get(name);
  if (target === undefined) {
    throw new Error(`clean: refusing unknown target ${JSON.stringify(name)}`);
  }
  await rm(target, { recursive: true, force: true });
}
