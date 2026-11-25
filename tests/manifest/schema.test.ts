import { readFile } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule, { type FormatsPlugin } from "ajv-formats";
import { describe, expect, it } from "vitest";
import { buildManifest } from "../../src/manifest/index.js";
import { manifestContext } from "./helpers.js";

const schemaPath = new URL("../../schemas/wash-manifest.v0.3.schema.json", import.meta.url);
const addFormats = addFormatsModule as unknown as FormatsPlugin;

describe("manifest JSON Schema", () => {
  it("accepts the emitted v0.3 manifest and rejects contract drift", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8")) as object;
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    const manifest = buildManifest(manifestContext());

    expect(validate(manifest), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...manifest, unexpected: true })).toBe(false);
    expect(validate({ ...manifest, version: "0.4" })).toBe(false);
  });
});
