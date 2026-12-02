import type { ExpectedPrefix, PiEntry, PiMessage, Snapshot } from "./session.js";

const knownEntries = new Set([
  "message",
  "model_change",
  "thinking_level_change",
  "usage",
  "compaction",
  "context_edit",
  "branch_summary",
  "custom",
  "custom_message",
  "label",
  "session_info",
]);
export const isKnownPiEntry = (type: string): boolean => knownEntries.has(type);

const knownRoles = new Set([
  "user",
  "assistant",
  "toolResult",
  "system",
  "custom",
  "bashExecution",
]);

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      block?.type === "text" && typeof block.text === "string" ? [block.text] : [],
    )
    .join("\n");
}

function observeToolMessage(
  message: PiMessage,
  pending: Map<string, string>,
  seenCalls: Set<string>,
): boolean {
  if (message.role === "toolResult") {
    const id = message.toolCallId;
    return (
      typeof id === "string" &&
      typeof message.toolName === "string" &&
      typeof message.isError === "boolean" &&
      pending.get(id) === message.toolName &&
      pending.delete(id)
    );
  }
  if (pending.size) return false;
  if (message.role === "assistant") {
    if (!Array.isArray(message.content)) return false;
    let hasToolCall = false;
    for (const part of message.content) {
      if (part?.type !== "toolCall") continue;
      hasToolCall = true;
      // Only native tool-use turns are supported. Provider transforms can discard
      // aborted/errored assistant calls even when SessionManager preserves them.
      if (
        message.stopReason !== "toolUse" ||
        typeof part.id !== "string" ||
        !part.id ||
        typeof part.name !== "string" ||
        !part.name ||
        seenCalls.has(part.id)
      )
        return false;
      seenCalls.add(part.id);
      pending.set(part.id, part.name);
    }
    return hasToolCall || message.stopReason === "stop";
  }
  return true;
}

export function legalCuts(branch: readonly PiEntry[]): { index: number; id: string }[] {
  const pending = new Map<string, string>();
  const seenCalls = new Set<string>();
  const seen = new Set<string>();
  let unsupported = false;
  return branch.flatMap((entry, index) => {
    // Do not propose any cut beyond an unverifiable prefix (including branch summaries
    // that can carry context from history outside the retained branch).
    const checked =
      !seen.has(entry.id) &&
      entry.parentId === (branch[index - 1]?.id ?? null) &&
      isKnownPiEntry(entry.type) &&
      entry.type !== "branch_summary" &&
      (entry.type !== "context_edit" ||
        (typeof entry.targetId === "string" && seen.has(entry.targetId))) &&
      (entry.type !== "compaction" ||
        (typeof entry.firstKeptEntryId === "string" &&
          (entry.firstKeptEntryId === entry.id || seen.has(entry.firstKeptEntryId))));
    if (
      !checked ||
      (entry.type === "message" &&
        (!entry.message ||
          !knownRoles.has(entry.message.role) ||
          !observeToolMessage(entry.message, pending, seenCalls)))
    )
      unsupported = true;
    seen.add(entry.id);
    const substantive =
      entry.type === "message" || entry.type === "compaction" || entry.type === "context_edit";
    return substantive && !unsupported && pending.size === 0 ? [{ index, id: entry.id }] : [];
  });
}

export function prefixAt(
  snapshot: Snapshot,
  view: { legalCuts: readonly { id: string }[] },
  cut: string,
): ExpectedPrefix {
  if (!view.legalCuts.some(({ id }) => id === cut))
    throw new Error("Pi cut is not a legal active-branch entry");
  const { source, leaf } = snapshot;
  source.branch(cut);
  try {
    const entries = source.getBranch();
    const context = source.buildSessionContext();
    const pending = new Map<string, string>();
    const seenCalls = new Set<string>();
    if (
      !context.messages.length ||
      context.messages.some((m) => !observeToolMessage(m, pending, seenCalls)) ||
      pending.size
    ) {
      throw new Error(
        "Pi's retained context has an incomplete tool pair after compaction or edits",
      );
    }
    const cwd = source.getHeader()?.cwd;
    if (!cwd) throw new Error("Pi source has no workspace identity");
    return { entries, context, cwd };
  } finally {
    source.branch(leaf);
  }
}
