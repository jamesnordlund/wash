import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "packages", "pi");
const bundle = join(root, "build", "pi");
await rm(bundle, { recursive: true, force: true });
await mkdir(bundle, { recursive: true });
execFileSync(
  process.execPath,
  [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(source, "tsconfig.json")],
  { cwd: root, stdio: "inherit" },
);
for (const name of ["package.json", "extension.ts"])
  await copyFile(join(source, name), join(bundle, name));
await copyFile(join(root, "LICENSE"), join(bundle, "LICENSE"));
await mkdir(join(bundle, "schemas"));
await copyFile(
  join(root, "schemas/wash-audit.v1.schema.json"),
  join(bundle, "schemas/wash-audit.v1.schema.json"),
);
process.stdout.write(`${bundle}\n`);
