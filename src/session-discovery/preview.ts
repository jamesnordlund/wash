import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LIMIT = 16 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const OBSERVED_REQUEST_BETAS = [
  "claude-code-20250219",
  "interleaved-thinking-2025-05-14",
  "context-management-2025-06-27",
  "thinking-token-count-2026-05-13",
  "effort-2025-11-24",
];
const BOOKKEEPING_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["queue-operation", ["operation", "timestamp", "content"]],
  ["file-history-snapshot", ["messageId", "snapshot", "isSnapshotUpdate"]],
  ["permission-mode", ["permissionMode", "mode", "timestamp"]],
  ["atis-latch", ["atis"]],
  [
    "cost-state",
    [
      "totalCostUSD",
      "totalAPIDuration",
      "totalAPIDurationWithoutRetries",
      "totalToolDuration",
      "totalLinesAdded",
      "totalLinesRemoved",
      "totalDuration",
      "startTime",
      "modelUsage",
      "hasUnknownModelCost",
    ],
  ],
]);
export class PreviewError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).every((key) => keys.includes(key));
}

function textBlocks(value: unknown): value is { type: "text"; text: string }[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (block) =>
        hasOnly(block, ["type", "text"]) && block.type === "text" && typeof block.text === "string",
    )
  );
}

function hash(value: unknown): boolean {
  return typeof value === "string" && SHA256.test(value);
}

function supportedEffort(value: unknown): boolean {
  return value === "high" || value === "medium";
}

function observedRequestOptions(params: unknown): string | undefined {
  // Request controls from the two tools-disabled 2.1.332 fixture turns.
  if (
    !hasOnly(params, [
      "model",
      "betas",
      "max_tokens",
      "thinking",
      "context_management",
      "output_config",
    ])
  )
    return "params fields or shape";
  const { betas, max_tokens, context_management: context, output_config } = params;
  if (params.model !== "claude-sonnet-4-6") return "params.model";
  if (
    !Array.isArray(betas) ||
    betas.length !== OBSERVED_REQUEST_BETAS.length ||
    !OBSERVED_REQUEST_BETAS.every((beta, index) => betas[index] === beta)
  )
    return "params.betas";
  if (typeof max_tokens !== "number" || !Number.isSafeInteger(max_tokens) || max_tokens <= 0)
    return "params.max_tokens";
  if (
    !hasOnly(params.thinking, ["type", "display"]) ||
    params.thinking.type !== "adaptive" ||
    params.thinking.display !== "omitted"
  )
    return "params.thinking";
  if (!hasOnly(output_config, ["effort"])) return "params.output_config";
  if (!supportedEffort(output_config.effort)) return "params.output_config.effort";
  if (!hasOnly(context, ["edits"]) || !Array.isArray(context.edits) || context.edits.length !== 1)
    return "params.context_management";
  const [edit] = context.edits;
  return hasOnly(edit, ["type", "keep"]) &&
    edit.type === "clear_thinking_20251015" &&
    edit.keep === "all"
    ? undefined
    : "params.context_management";
}

function observedCacheControl(value: unknown, lastMessage: number): boolean {
  // Both requests cache the two system blocks and a text block of the final message.
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry, index) => {
      if (
        !hasOnly(entry, ["path", "value"]) ||
        !hasOnly(entry.value, ["type"]) ||
        entry.value.type !== "ephemeral" ||
        !Array.isArray(entry.path)
      )
        return false;
      const [root, item, field, block] = entry.path;
      if (index < 2) return entry.path.length === 2 && root === "system" && item === index;
      return (
        entry.path.length === 4 &&
        root === "messages" &&
        item === lastMessage &&
        field === "content" &&
        typeof block === "number" &&
        Number.isSafeInteger(block) &&
        block >= 0
      );
    })
  );
}

function apiMetadata(row: Record<string, unknown>): string | undefined {
  if (typeof row.sessionId !== "string") return "API request sessionId";
  if (row.type === "api-request-blob") {
    // An unlinked wire-message copy, not an additional conversation message.
    if (
      !hasOnly(row, ["type", "sessionId", "hash", "message"]) ||
      !hash(row.hash) ||
      !hasOnly(row.message, ["role", "content"]) ||
      (row.message.role !== "user" && row.message.role !== "assistant") ||
      !textBlocks(row.message.content)
    )
      return "API request blob";
    return;
  }
  if (row.version !== "2.1.332" || typeof row.timestamp !== "string" || !hash(row.shapeHash))
    return "API request header";
  if (row.type === "api-request-shape") {
    if (
      !hasOnly(row, ["type", "sessionId", "shapeHash", "timestamp", "version", "shape"]) ||
      !hasOnly(row.shape, ["system", "tools"]) ||
      !textBlocks(row.shape.system) ||
      !Array.isArray(row.shape.tools) ||
      row.shape.tools.length !== 0
    )
      return "API request shape";
    return;
  }
  if (
    !hasOnly(row, [
      "type",
      "sessionId",
      "id",
      "timestamp",
      "version",
      "querySource",
      "shapeHash",
      "params",
      "thread",
      "echoWireToolInputs",
      "keep",
      "tail",
      "cacheControl",
      "requestDigest",
    ])
  )
    return "API request fields";
  if (typeof row.id !== "string" || row.id.length === 0) return "API request id";
  if (row.querySource !== "sdk") return "API request querySource";
  if (!hasOnly(row.thread, ["type"]) || row.thread.type !== "none") return "API request thread";
  const invalidOption = observedRequestOptions(row.params);
  if (invalidOption) return invalidOption;
  if (row.echoWireToolInputs !== false) return "API request echoWireToolInputs";
  if (row.keep !== 0) return "API request keep";
  if (!Array.isArray(row.tail) || row.tail.length === 0 || !row.tail.every(hash))
    return "API request tail";
  if (!observedCacheControl(row.cacheControl, row.tail.length - 1))
    return "API request cacheControl";
  return hash(row.requestDigest) ? undefined : "API request requestDigest";
}

function promptAttachment(row: Record<string, unknown>, afterAssistant: boolean): boolean {
  if (
    !hasOnly(row, [
      "type",
      "uuid",
      "parentUuid",
      "sessionId",
      "cwd",
      "isSidechain",
      "attachment",
      "timestamp",
      "rendered",
      "renderedRole",
      "userType",
      "entrypoint",
      "version",
      "gitBranch",
    ])
  )
    return false;
  const attachment = row.attachment;
  if (!record(attachment)) return false;
  const unrendered = row.rendered === undefined && row.renderedRole === undefined;
  const pinned = row.version === "2.1.332" && row.entrypoint === "sdk-cli";
  if (attachment.type === "prompt_snapshot") {
    return (
      pinned &&
      unrendered &&
      hasOnly(attachment, [
        "type",
        "systemPrompt",
        "tools",
        "cliPrefix",
        "reminderFold",
        "echoWireToolInputs",
        "contextRendering",
      ]) &&
      Array.isArray(attachment.systemPrompt) &&
      attachment.systemPrompt.length > 0 &&
      attachment.systemPrompt.every((part) => typeof part === "string") &&
      typeof attachment.reminderFold === "boolean" &&
      typeof attachment.echoWireToolInputs === "boolean" &&
      attachment.contextRendering === "announced" &&
      (afterAssistant
        ? Array.isArray(attachment.tools) &&
          attachment.tools.length === 0 &&
          typeof attachment.cliPrefix === "string"
        : attachment.tools === undefined && attachment.cliPrefix === undefined)
    );
  }
  if (afterAssistant) return false;
  if (attachment.type === "session_context" && unrendered)
    return pinned && hasOnly(attachment, ["type", "context"]) && hasOnly(attachment.context, []);

  if (
    !Array.isArray(row.rendered) ||
    row.rendered.length === 0 ||
    !row.rendered.every((part) => hasOnly(part, ["content"]) && typeof part.content === "string") ||
    !row.rendered.some((part) => part.content.trim() !== "")
  )
    return false;
  if (attachment.type === "session_context")
    return (
      row.renderedRole === "user" &&
      hasOnly(attachment, ["type", "context"]) &&
      (attachment.context === undefined || hasOnly(attachment.context, []))
    );
  if (row.renderedRole !== "system") return false;
  if (attachment.type === "date")
    return (
      hasOnly(attachment, ["type", "date"]) &&
      (attachment.date === undefined || typeof attachment.date === "string")
    );
  if (!pinned) return false;
  if (attachment.type === "environment") {
    const snapshot = attachment.snapshot;
    return (
      hasOnly(attachment, ["type", "snapshot"]) &&
      hasOnly(snapshot, [
        "workingDirectory",
        "isWorktree",
        "isGitRepo",
        "additionalWorkingDirectories",
        "platform",
        "shell",
        "osVersion",
      ]) &&
      snapshot.workingDirectory === row.cwd &&
      typeof snapshot.isWorktree === "boolean" &&
      typeof snapshot.isGitRepo === "boolean" &&
      Array.isArray(snapshot.additionalWorkingDirectories) &&
      snapshot.additionalWorkingDirectories.length === 0 &&
      snapshot.platform === "darwin" &&
      typeof snapshot.shell === "string" &&
      typeof snapshot.osVersion === "string"
    );
  }
  if (attachment.type === "model") {
    const identity = attachment.identity;
    return (
      hasOnly(attachment, ["type", "identity", "text"]) &&
      hasOnly(identity, ["modelId", "marketingName", "knowledgeCutoff"]) &&
      typeof identity.modelId === "string" &&
      typeof identity.marketingName === "string" &&
      typeof identity.knowledgeCutoff === "string" &&
      typeof attachment.text === "string"
    );
  }
  return (
    attachment.type === "total_tokens_reminder" &&
    hasOnly(attachment, ["type", "text"]) &&
    typeof attachment.text === "string"
  );
}

export function sessionDirectory(workspace: string): string {
  return join(
    resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")),
    "projects",
    // Claude 2.1.332 also maps spaces and non-ASCII characters to dashes.
    // Do not scan for other encodings if this exact layout is unavailable.
    workspace.replace(/[^a-zA-Z0-9-]/g, "-"),
  );
}

async function snapshot(input: string, normal: boolean) {
  try {
    const path = join(await realpath(dirname(input)), basename(input));
    if (normal && path !== input) throw new Error();
    // Do not follow the final symlink or block opening a FIFO. Compare the open object
    // with the named object after reading; the hash binds the displayed bytes, not a lock.
    if (!(await lstat(path)).isFile()) throw new Error();
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await fd.stat({ bigint: true });
      if (
        !before.isFile() ||
        before.size <= 0n ||
        before.size > BigInt(LIMIT) ||
        before.nlink !== 1n
      )
        throw new Error();
      const buffer = Buffer.alloc(Number(before.size));
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
      const after = await lstat(path, { bigint: true });
      if (
        bytesRead !== buffer.length ||
        before.ino !== after.ino ||
        before.dev !== after.dev ||
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs ||
        (await realpath(path)) !== path
      )
        throw new Error();
      return { path, buffer, revision: createHash("sha256").update(buffer).digest("hex") };
    } finally {
      await fd.close();
    }
  } catch {
    throw new PreviewError(
      "source missing, unsafe, unreadable, oversized, or changed during the read",
    );
  }
}

export async function readPreview(
  workspace: string,
  id: string | undefined,
  file: string | undefined,
  revision: string | undefined,
) {
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK)
    throw new PreviewError("safe session-file opening is unavailable on this platform");
  const stored = await snapshot(
    id ? join(sessionDirectory(workspace), `${id}.jsonl`) : resolve(file!),
    id !== undefined,
  );
  if (revision !== undefined && revision !== stored.revision)
    throw new PreviewError("source revision changed; browse again");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.buffer);
    if (!text.endsWith("\n")) throw new Error();
  } catch {
    throw new PreviewError("source is not complete UTF-8 JSONL");
  }

  const rows: { uuid: string; role: "user" | "assistant" | "attachment"; text: string }[] = [];
  const ids = new Set<string>();
  const sessionIds = new Set(id ? [id] : []);
  let leafHint: string | undefined;
  let ambiguousMarker: number | undefined;
  let cwd: string | undefined;
  let metadata = 0;
  let environment = 0;
  const lines = text.slice(0, -1).split("\n");
  for (const [index, line] of lines.entries()) {
    const unsupported = (reason: string) => new PreviewError(`record ${index + 1}: ${reason}`);
    let r;
    try {
      r = JSON.parse(line);
      if (r === null || typeof r !== "object" || Array.isArray(r)) throw new Error();
    } catch {
      throw unsupported("malformed JSONL");
    }
    if (
      r.type === "summary" ||
      r.isCompactSummary ||
      r.subtype === "compact_boundary" ||
      r.subtype === "microcompact_boundary"
    ) {
      throw unsupported(
        "compaction is unsupported; retained summaries can carry omitted reasoning",
      );
    }
    if (r.sessionId !== undefined) {
      if (typeof r.sessionId !== "string" || !UUID.test(r.sessionId))
        throw unsupported("invalid session ID");
      sessionIds.add(r.sessionId);
    }
    if (sessionIds.size > 1) throw unsupported("ambiguous session identity");
    if (r.cwd !== undefined) {
      if (typeof r.cwd !== "string" || !isAbsolute(r.cwd) || (cwd !== undefined && cwd !== r.cwd))
        throw unsupported("ambiguous workspace");
      cwd = r.cwd;
    }
    if (
      r.isSidechain ||
      r.agentId ||
      r.isMeta ||
      r.isApiErrorMessage ||
      r.toolUseResult ||
      r.sourceToolAssistantUUID ||
      r.logicalParentUuid
    ) {
      throw unsupported("side chain, special message, or alternate parent is unsupported");
    }
    if (r.type !== "user" && r.type !== "assistant" && r.type !== "attachment") {
      if (
        r.type === "api-request-blob" ||
        r.type === "api-request-shape" ||
        r.type === "api-request"
      ) {
        const invalidField = apiMetadata(r);
        if (invalidField) throw unsupported(`unsupported ${invalidField}`);
        metadata++;
        continue;
      }
      if (r.uuid !== undefined || r.parentUuid !== undefined || r.message !== undefined)
        throw unsupported("unknown conversation record");
      if (r.type === "last-prompt") {
        if (r.leafUuid !== undefined) {
          if (typeof r.leafUuid !== "string" || !UUID.test(r.leafUuid))
            throw unsupported("invalid leaf marker");
          if (
            !hasOnly(r, ["type", "sessionId", "lastPrompt", "leafUuid"]) ||
            (r.lastPrompt !== undefined && typeof r.lastPrompt !== "string") ||
            r.leafUuid !== rows.at(-1)?.uuid
          )
            throw unsupported("ambiguous conversation leaf");
          leafHint = r.leafUuid;
        } else if (
          typeof r.lastPrompt !== "string" ||
          r.lastPrompt.trim() === "" ||
          typeof r.sessionId !== "string" ||
          Object.keys(r).some(
            (key) => key !== "type" && key !== "lastPrompt" && key !== "sessionId",
          )
        ) {
          // Only the plain prompt metadata shape is known to be non-binding.
          ambiguousMarker ??= index + 1;
        }
      } else if (r.type === "mode") {
        // Ordinary --resume records this unlinked mode without changing the chain.
        if (
          r.mode !== "normal" ||
          typeof r.sessionId !== "string" ||
          !hasOnly(r, ["type", "mode", "sessionId"])
        )
          throw unsupported("unrecognized metadata or context edits");
      } else {
        const fields = BOOKKEEPING_FIELDS.get(r.type);
        if (!fields || !hasOnly(r, ["type", "sessionId", ...fields]))
          throw unsupported("unrecognized metadata or context edits");
      }
      metadata++;
      continue;
    }
    const previous = rows.at(-1);
    const afterAssistant = previous?.role === "assistant";
    const afterSnapshot = previous?.role === "attachment" && rows.at(-2)?.role === "assistant";
    const validRole =
      !previous || afterSnapshot
        ? r.type === "user"
        : afterAssistant
          ? r.type === "user" || r.type === "attachment"
          : r.type !== "user";
    if (
      typeof r.uuid !== "string" ||
      !UUID.test(r.uuid) ||
      ids.has(r.uuid) ||
      r.parentUuid !== (previous?.uuid ?? null) ||
      !validRole ||
      r.leafUuid !== undefined
    ) {
      throw unsupported(
        "ambiguous or unsupported conversation chain (expected alternating user/assistant text)",
      );
    }
    if (!sessionIds.has(r.sessionId) || typeof r.cwd !== "string")
      throw unsupported("missing message identity or workspace");
    if (r.type === "attachment") {
      if (!promptAttachment(r, afterAssistant)) throw unsupported("unrecognized attachment");
      if (r.attachment.type === "environment") environment++;
      ids.add(r.uuid);
      rows.push({ uuid: r.uuid, role: "attachment", text: "" });
      continue;
    }
    if (r.version !== "2.1.332" || r.entrypoint !== "sdk-cli")
      throw unsupported("unsupported Claude Code saved-record profile");
    if (r.type === "assistant" && r.effort !== undefined && !supportedEffort(r.effort))
      throw unsupported("unsupported assistant effort");
    if (r.message?.role !== r.type || r.message.context_management != null) {
      throw unsupported("unexpected message role or context edits");
    }
    const content: unknown = r.message.content;
    // No tool pairs, thinking, or inferred pairing/round reconstruction.
    const message =
      typeof content === "string"
        ? content
        : textBlocks(content)
          ? content.map((block) => block.text).join("\n")
          : null;
    if (
      message === null ||
      message.trim() === "" ||
      (r.type === "assistant" && r.message.stop_reason !== "end_turn")
    )
      throw unsupported(
        "only completed plain-text turns are supported; tool pairs and other content are unsupported",
      );
    ids.add(r.uuid);
    rows.push({ uuid: r.uuid, role: r.type, text: message });
  }
  if (ambiguousMarker !== undefined)
    throw new PreviewError(`record ${ambiguousMarker}: ambiguous leafless last-prompt marker`);
  if (environment !== 1) throw new PreviewError("missing or ambiguous linked environment profile");
  const leaf = rows.at(-1);
  if (
    !leaf ||
    (leaf.role === "attachment" && (rows.at(-2)?.role !== "assistant" || leafHint !== leaf.uuid)) ||
    (leafHint !== undefined && leafHint !== leaf.uuid)
  )
    throw new PreviewError("missing or ambiguous conversation leaf");
  const sessionId = [...sessionIds][0];
  const fileId = basename(stored.path, ".jsonl").toLowerCase();
  if (!sessionId || (UUID.test(fileId) && fileId !== sessionId))
    throw new PreviewError("source filename and saved session identity do not agree");
  let recordedWorkspace: string;
  try {
    recordedWorkspace = await realpath(cwd!);
    if (!(await stat(recordedWorkspace)).isDirectory()) throw new Error();
  } catch {
    throw new PreviewError("recorded workspace is unavailable");
  }
  if (id && recordedWorkspace !== workspace)
    throw new PreviewError("recorded workspace does not match invocation directory");
  return {
    path: stored.path,
    revision: stored.revision,
    sessionId,
    workspace: recordedWorkspace,
    leaf: leaf.uuid,
    rows,
    metadata,
  };
}
