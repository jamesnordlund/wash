import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock, UuidGen } from "../../src/core/index.js";
import type { ReplacementTail } from "../../src/replacement-tail/index.js";
import type { SessionSource } from "../../src/clone-writer/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

export { silentLogger };

export function fixedClock(): Clock {
  return { now: () => new Date("2026-07-07T21:14:33.000Z") };
}

/** Deterministic sequential UUIDs: `u-0`, `u-1`, ... */
export function seqUuidGen(): UuidGen {
  let n = 0;
  return { next: () => `u-${n++}` };
}

export function tail(overrides: Partial<ReplacementTail> = {}): ReplacementTail {
  return {
    syntheticUserMessage: "It's been established the rename-only approach is correct.",
    syntheticAssistantMessage: "Acknowledged. Continuing from the established context.",
    recordsWritten: 2,
    tokenEstimate: 20,
    mode: "open",
    claims: [],
    ...overrides,
  };
}

/**
 * Materialize a fixture into a temp project dir as `<stem>.jsonl` (the stem is the
 * source session id) plus a byte-identical snapshot copy, and return
 * a `SessionSource` pointing at both. Byte-for-byte fidelity is preserved (raw
 * fixture bytes are written unchanged).
 */
export async function stageSource(
  fixtureName: string,
  sessionId: string,
): Promise<{ dir: string; source: SessionSource; sourceBytes: Buffer }> {
  const dir = await mkdtemp(join(tmpdir(), "wash-clone-"));
  const bytes = Buffer.from(loadFixture(fixtureName), "utf8");
  const originalPath = join(dir, `${sessionId}.jsonl`);
  const snapDir = join(dir, "snap");
  await mkdir(snapDir, { recursive: true });
  const snapshotPath = join(snapDir, `${sessionId}.jsonl`);
  await writeFile(originalPath, bytes);
  await writeFile(snapshotPath, bytes);
  return {
    dir,
    sourceBytes: bytes,
    source: {
      kind: "jsonl",
      originalPath,
      snapshotPath,
      encodedCwd: "-repo",
    },
  };
}
