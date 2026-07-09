import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Logger } from "../../src/core/index.js";

const here = dirname(fileURLToPath(import.meta.url));

export function loadFixture(name: string): string {
  return readFileSync(join(here, name), "utf8");
}

export const silentLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};
