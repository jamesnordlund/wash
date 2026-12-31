import {
  buildSessionProjection,
  SessionManager,
  VERSION,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
  type SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";
import { realpathSync, statSync, writeSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { legalCuts, observeToolMessage, textOf } from "../../dist/pi/native-context.js";
import { quote, safeReview, type Review } from "../../dist/review.js";
import { reviewUI } from "./review-ui.js";

function excerpt(entry: SessionEntry, end = false): string {
  if (entry.type === "message" && typeof entry.message?.role !== "string")
    return "message (no text)";
  const item = entry.type === "message" ? entry.message : entry;
  const role = entry.type === "message" ? entry.message.role : entry.type;
  const text = "content" in item ? textOf(item.content) : "summary" in item ? item.summary : "";
  const label = /^[a-zA-Z_]+$/.test(role) ? role : quote(role);
  if (!text || typeof text !== "string") return label + " (no text)";
  const limit = 120;
  const chars = [...(end ? text.slice(-2 * limit) : text.slice(0, 2 * limit))];
  const short = end ? chars.slice(-limit) : chars.slice(0, limit);
  const mark = chars.length > short.length ? "…" : "";
  return `${label} ${end ? mark : ""}${quote(short.join(""))}${end ? "" : mark}`;
}

function completedTurns(branch: SessionEntry[]): Review["cuts"] {
  const cuts = [];
  let user: SessionEntry | undefined;
  for (const { index, id } of legalCuts(branch)) {
    const entry = branch[index]!;
    if (entry.type !== "message") continue;
    if (entry.message.role === "user") {
      if (user) break;
      user = entry;
    }
    if (entry.message.role === "toolResult" && !user) break;
    if (entry.message.role !== "assistant" || entry.message.stopReason !== "stop") continue;
    if (!user) break;
    const omitted = branch[index + 1];
    cuts.push({
      id,
      retained: `${excerpt(user)} · ${excerpt(entry, true)}`,
      omitted: omitted ? excerpt(omitted) : null,
    });
    user = undefined;
  }
  return cuts;
}

const validId = (id: string) =>
  typeof id === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id);

function outside(workspace: string, path: string) {
  const fromWorkspace = relative(workspace, path);
  return (
    isAbsolute(fromWorkspace) || fromWorkspace === ".." || fromWorkspace.startsWith(`..${sep}`)
  );
}

function savedFile(path: string | undefined, workspace: string) {
  if (!path) throw new Error("Missing Pi session");
  const file = realpathSync.native(resolve(path));
  const stat = statSync(file, { bigint: true });
  if (!stat.isFile() || !stat.size || stat.nlink !== 1n || !outside(workspace, file))
    throw new Error("Unsafe Pi file");
  return { file, path, revision: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs] };
}

function snapshot(ctx: ExtensionContext) {
  if (
    ctx.mode !== "tui" ||
    ctx.hasUI !== true ||
    ctx.isIdle() !== true ||
    ctx.hasPendingMessages() !== false
  )
    throw new Error("Pi is not idle");
  const sm = ctx.sessionManager;
  const id = sm.getSessionId();
  const workspace = realpathSync.native(ctx.cwd);
  const header = sm.getHeader();
  const path = sm.getSessionDir();
  if (
    !validId(id) ||
    !path ||
    header?.id !== id ||
    realpathSync.native(header.cwd) !== workspace ||
    realpathSync.native(sm.getCwd()) !== workspace
  )
    throw new Error("Missing Pi identity");
  // Pi forks into getSessionDir(), not necessarily the source file's directory.
  const dir = realpathSync.native(resolve(path));
  if (
    !statSync(dir).isDirectory() ||
    !outside(workspace, dir) ||
    !safeReview(dir) ||
    dir.includes("\n")
  )
    throw new Error("Unsafe Pi destination");
  const saved = savedFile(sm.getSessionFile(), workspace);
  const leaf = sm.getLeafId();
  const branch = structuredClone(sm.getBranch());
  const ids = new Set<string>();
  let parent: string | null = null;
  for (const entry of branch) {
    if (!validId(entry.id) || ids.has(entry.id) || entry.parentId !== parent)
      throw new Error("Ambiguous Pi branch");
    ids.add(entry.id);
    parent = entry.id;
  }
  if (!leaf || leaf !== parent) throw new Error("Missing Pi leaf");
  return { id, workspace, dir, ...saved, leaf, branch, parentSession: header.parentSession };
}

function throughCut(branch: SessionEntry[], cutId: string) {
  const cut = branch.findIndex(({ id }) => id === cutId);
  // Pi falls back to the tip for an unknown leaf. Never project a missing cut.
  if (cut < 0) throw new Error("Missing Pi cut");
  // Forks move labels to the tail and can redirect a compaction anchor past a label.
  const ids = branch
    .slice(0, cut + 1)
    .filter(({ type }) => type !== "label")
    .map(({ id }) => id);
  return { cut, ids, messages: buildSessionProjection(branch, cutId).messages };
}

function stateOnly(entry: SessionEntry) {
  return entry.type === "message"
    ? entry.message.role === "system"
    : [
        "model_change",
        "thinking_level_change",
        "usage",
        "custom",
        "label",
        "session_info",
      ].includes(entry.type);
}

function observedOnce(before: SessionEntry[], after: SessionEntry[], correction: string) {
  if (!isDeepStrictEqual(after.slice(0, before.length), before)) return false;
  const additions = after.slice(before.length);
  const first = additions.find((entry) => !stateOnly(entry));
  if (first?.type !== "message" || first.message.role !== "user") return false;
  if (
    additions.some(
      (entry) => entry !== first && entry.type === "message" && entry.message.role === "user",
    )
  )
    return false;
  const content = first.message.content;
  return (
    content === correction ||
    (Array.isArray(content) &&
      content.length === 1 &&
      content[0]?.type === "text" &&
      content[0].text === correction)
  );
}

function terminalNotice(message: string) {
  try {
    writeSync(1, `\nWash: ${message}\n`);
  } catch {
    // The terminal may already have disconnected.
  }
}

function notify(ctx: ExtensionContext, message: string, kind: "warning" | "info" = "warning") {
  try {
    ctx.ui.notify(message, kind);
  } catch {
    terminalNotice(message);
  }
}

export default function wash(pi: ExtensionAPI): void {
  let running: AbortController | undefined;
  let switching: ((event: SessionShutdownEvent, ctx: ExtensionContext) => void) | undefined;
  pi.on("session_shutdown", (event, ctx) => {
    if (switching) switching(event, ctx);
    else running?.abort();
  });
  pi.registerCommand("wash", {
    description: "Fork through a completed answer and send a reviewed correction",
    handler: async (args, ctx) => {
      if (args.trim()) return notify(ctx, "Usage: /wash");
      if (typeof VERSION !== "string" || !/^1\.[1-9]\d+\.(?:0|[1-9]\d*)$/u.test(VERSION))
        return notify(ctx, "Wash requires interactive Pi >=1.10.0 <2.0.0.");
      if (running) return notify(ctx, "Wash is already in progress.");
      const controller = new AbortController();
      running = controller;
      const interrupt = () => controller.abort();
      process.stdout.on("resize", interrupt);
      process.stdin.once("end", interrupt);
      process.stdin.once("close", interrupt);
      let forkId: string | undefined;
      let target: string | undefined;
      let attempted = false;
      let entered = false;
      let locator = "";
      const recovery = () => {
        const status = attempted
          ? "Delivery and persistence uncertain. Inspect native history first. Do not resend."
          : "Correction unsent.";
        return forkId
          ? `Pi fork ${forkId}. ${status} ${locator}`
          : `Fork identity uncertain. ${status} Inspect native history in Pi's session picker first. Do not retry. ${locator}`;
      };
      // A fatal rebind stops the TUI and exits without settling the fork promise.
      const onExit = () => terminalNotice(recovery());
      try {
        const source = snapshot(ctx);
        const cuts = completedTurns(source.branch);
        if (!cuts.length) return notify(ctx, "No completed, safe user turn on the active branch.");
        const signal = ctx.signal
          ? AbortSignal.any([ctx.signal, controller.signal])
          : controller.signal;
        const choice = await reviewUI(
          ctx.ui,
          { source: source.id, workspace: source.workspace, cuts },
          signal,
        );
        if (signal.aborted) return terminalNotice("Review interrupted. No fork or send.");
        if (!choice) return notify(ctx, "Wash cancelled. No fork or send.");
        if (
          !isDeepStrictEqual(source, snapshot(ctx)) ||
          !cuts.some(({ id }) => id === choice.cutId)
        )
          return notify(ctx, "Pi source changed. No fork or send.");
        const prefix = throughCut(source.branch, choice.cutId);
        const pending = new Map<string, string>();
        const seenCalls = new Set<string>();
        if (
          !prefix.messages.every((message) => observeToolMessage(message, pending, seenCalls)) ||
          pending.size
        )
          return notify(ctx, "Pi cannot restore complete tool pairs at this cut. No fork or send.");
        const directory = `--session-dir '${source.dir.replaceAll("'", "'\\''")}'`;
        const picker = `In the same workspace/profile: pi --resume ${directory}`;
        locator = picker;
        const checkId = (id: string, expected: string | undefined) => {
          if (!validId(id) || id === source.id || id.endsWith(".jsonl"))
            throw new Error("Invalid fork identity");
          if (expected && expected !== id) {
            locator = `Reported Pi IDs ${expected} and ${id} are unverified. ${picker}`;
            forkId = undefined;
            throw new Error("Conflicting fork identity");
          }
          return id;
        };
        switching = (event, current) => {
          try {
            if (
              event.reason !== "fork" ||
              current.sessionManager.getSessionId() !== source.id ||
              current.sessionManager.getSessionFile() !== source.path
            )
              return interrupt();
            if (event.targetSessionFile !== undefined) {
              target = savedFile(event.targetSessionFile, source.workspace).file;
              if (target === source.file || dirname(target) !== source.dir) return interrupt();
              forkId = checkId(SessionManager.open(target).getSessionId(), forkId);
              locator = `Recover on this fork in the same workspace/profile: pi --session ${forkId} ${directory}`;
            }
          } catch {
            interrupt();
          }
          notify(
            current,
            forkId
              ? `Switching sessions. Pi reported target ID ${forkId}. If Pi exits, inspect native history. ${picker}`
              : `Switching sessions. If Pi exits now: ${recovery()}`,
          );
        };
        process.once("exit", onExit);
        const result = await ctx.fork(choice.cutId, {
          position: "at",
          withSession: async (next) => {
            if (entered) return;
            entered = true;
            // Once Pi supplies a replacement, even reading its identity can fail.
            const expected = forkId;
            forkId = undefined;
            if (expected) locator = `Reported Pi ID ${expected} is unverified. ${picker}`;
            try {
              const id = checkId(next.sessionManager.getSessionId(), expected);
              if (!expected) locator = `Replacement ID ${id} not verified. ${picker}`;
              if (controller.signal.aborted) return notify(next, recovery());
              const fork = snapshot(next);
              if (
                fork.id !== id ||
                fork.workspace !== source.workspace ||
                fork.dir !== source.dir ||
                fork.file === source.file ||
                dirname(fork.file) !== source.dir ||
                (target && fork.file !== target) ||
                (fork.parentSession !== undefined && fork.parentSession !== resolve(source.path))
              )
                return notify(next, recovery());
              const kept = throughCut(fork.branch, choice.cutId);
              if (
                !fork.branch.slice(kept.cut + 1).every(stateOnly) ||
                !isDeepStrictEqual(kept.ids, prefix.ids) ||
                // The saved messages omit undefined fields present in the live session.
                JSON.stringify(kept.messages) !== JSON.stringify(prefix.messages)
              )
                return notify(next, recovery());
              forkId = id;
              locator = `Session directory: ${quote(source.dir)}.`;
              notify(
                next,
                `Pi fork ${forkId}. Sending now. If interrupted, inspect history before recovery. ${locator}`,
                "info",
              );
              attempted = true;
              await next.sendUserMessage(choice.correction, { expandPromptTemplates: false });
              const after = snapshot(next);
              if (
                after.id !== forkId ||
                after.file !== fork.file ||
                after.workspace !== fork.workspace ||
                !observedOnce(fork.branch, after.branch, choice.correction)
              )
                return notify(next, recovery());
              // Pi replaces a trailing info notice with its own fork status.
              notify(next, `Correction observed once in Pi fork ${forkId}.`);
            } catch {
              notify(next, recovery());
            }
          },
        });
        if (result.cancelled && !entered && !target)
          terminalNotice("Pi vetoed the fork. No fork or send.");
        else if (!entered) terminalNotice(recovery());
      } catch {
        if (switching) terminalNotice(recovery());
        else if (!controller.signal.aborted)
          notify(
            ctx,
            "Wash needs a safe review and an idle, saved Pi session outside the workspace. No fork or send.",
          );
      } finally {
        process.off("exit", onExit);
        process.stdout.off("resize", interrupt);
        process.stdin.off("end", interrupt);
        process.stdin.off("close", interrupt);
        switching = undefined;
        running = undefined;
        interrupt();
      }
    },
  });
}
