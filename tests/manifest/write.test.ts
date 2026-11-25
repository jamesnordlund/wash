import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import {
  buildManifest,
  discardManifest,
  stageManifest,
  writeManifest,
} from "../../src/manifest/index.js";
import { manifestContext, fixedClock, silentLogger } from "./helpers.js";

const FILENAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-wash\.(json|md)$/;

describe("writeManifest — filenames + content", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("keeps final manifest paths absent while candidates are staged", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-manifest-"));
    const staged = await stageManifest(buildManifest(manifestContext()), dir, {
      clock: fixedClock(),
      logger: silentLogger,
    });
    await expect(stat(staged.stagedJsonPath)).resolves.toBeTruthy();
    await expect(stat(staged.stagedReadyPath)).resolves.toBeTruthy();
    await expect(stat(staged.jsonPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(staged.readyPath)).rejects.toMatchObject({ code: "ENOENT" });
    await discardManifest(staged);
  });

  it("writes <TS>Z-wash.json and <TS>Z-wash.md with no colon in the name", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-manifest-"));
    const m = buildManifest(manifestContext());
    const { jsonPath, mdPath, readyPath } = await writeManifest(m, dir, {
      clock: fixedClock(),
      logger: silentLogger,
    });

    expect(basename(jsonPath)).toBe("2026-07-07T21-14-33Z-wash.json");
    expect(basename(mdPath)).toBe("2026-07-07T21-14-33Z-wash.md");
    expect(basename(jsonPath)).not.toContain(":");
    expect(basename(jsonPath)).toMatch(FILENAME);
    expect(basename(mdPath)).toMatch(FILENAME);
    expect(basename(readyPath)).toBe("2026-07-07T21-14-33Z-wash.ready");

    const ready = JSON.parse(await readFile(readyPath, "utf8"));
    expect(ready.manifest).toBe(basename(jsonPath));
    expect(ready.manifest_sha256).toBe(
      createHash("sha256")
        .update(await readFile(jsonPath))
        .digest("hex"),
    );
    expect(ready.markdown_sha256).toBe(
      createHash("sha256")
        .update(await readFile(mdPath))
        .digest("hex"),
    );

    const entries = await readdir(dir);
    expect(entries.sort()).toEqual([
      "2026-07-07T21-14-33Z-wash.json",
      "2026-07-07T21-14-33Z-wash.md",
      "2026-07-07T21-14-33Z-wash.ready",
    ]);
  });

  it("the JSON file schema-validates (shape assertion) and Markdown counterpart exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-manifest-"));
    const m = buildManifest(manifestContext());
    const { jsonPath, mdPath } = await writeManifest(m, dir, {
      clock: fixedClock(),
      logger: silentLogger,
    });

    const parsed = JSON.parse(await readFile(jsonPath, "utf8"));
    expect(parsed.version).toBe("0.3");
    expect(parsed.created_at).toBe("2026-07-07T21:14:33.000Z");
    expect(parsed.replacement_tail.active_context_mentions_prior_agent_failure).toBe(false);
    expect(parsed.boundary).toBeTruthy();
    expect(parsed.disk_reconciliation).toBeTruthy();

    const md = await readFile(mdPath, "utf8");
    expect(md).toContain("# Wash Manifest");
    expect(md).toContain("## Boundary");
  });
});
