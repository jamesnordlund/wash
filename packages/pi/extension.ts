import {
  getAgentDir,
  getPackageDir,
  SessionManager,
  VERSION,
  type ExtensionAPI,
  type FileEntry,
} from "@earendil-works/pi-coding-agent";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runPiWash, type PiCommand } from "./runtime/pi/command.js";
import { snapshotSession } from "./runtime/pi/session.js";
import { reviewUI } from "./review-ui.js";

// Pi may paint saved fields before this extension can validate them. Do not
// ship an enable switch until a safe leading review surface is demonstrated.
const operatorPublicationCleared = false;
const inMemory = (cwd: string, entries: unknown[]) =>
  SessionManager.inMemory(cwd, undefined, entries as FileEntry[]);

function supportedPreviewLaunch() {
  if (
    VERSION !== "1.6.0" ||
    process.platform !== "darwin" ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY ||
    process.execArgv.length ||
    process.env.NODE_OPTIONS ||
    ["PI_PACKAGE_DIR", "PI_TUI_WRITE_LOG", "PI_TUI_DEBUG", "PI_TUI_DEBUG_REDRAW"].some((name) =>
      Object.hasOwn(process.env, name),
    ) ||
    process.env.PI_CODING_AGENT_SESSION_DIR ||
    process.env.SSH_CLIENT ||
    process.env.SSH_CONNECTION ||
    process.env.SSH_TTY ||
    process.env.MOSH_CONNECTION
  )
    return;
  const required = new Set([
    "--no-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-approve",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--offline",
  ]);
  let extension, session, directory;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (required.delete(flag!)) continue;
    const value = argv[++i];
    if (!value || value.startsWith("-")) return;
    if (flag === "-e" && extension === undefined) extension = value;
    else if (flag === "--session" && session === undefined) session = value;
    else if (flag === "--session-dir" && directory === undefined) directory = value;
    else return;
  }
  if (
    required.size ||
    !extension ||
    !isAbsolute(extension) ||
    !directory ||
    !isAbsolute(directory) ||
    resolve(directory) !== directory ||
    !session ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/.test(session)
  )
    return;
  try {
    const packageRoot = realpathSync(getPackageDir());
    const metadata = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    if (
      metadata.name !== "@earendil-works/pi-coding-agent" ||
      metadata.version !== "1.6.0" ||
      metadata.version !== VERSION ||
      realpathSync(process.argv[1]!) !==
        realpathSync(join(packageRoot, "dist", "bundle", "cli.js")) ||
      realpathSync(extension) !== realpathSync(fileURLToPath(import.meta.url))
    )
      return;
    return { session, directory, cwd: realpathSync(process.cwd()) };
  } catch {
    return;
  }
}

export default function wash(pi: ExtensionAPI) {
  let armedRevision: string | undefined;
  let disarmed = false;
  let running: AbortController | undefined;
  const matches = (
    ctx: Pick<PiCommand, "mode" | "hasUI" | "sessionManager" | "cwd" | "isIdle">,
  ) => {
    const launch = supportedPreviewLaunch();
    if (!launch) return false;
    try {
      if (
        ctx.mode !== "tui" ||
        ctx.hasUI !== true ||
        !ctx.isIdle() ||
        process.stdin.readableEnded ||
        process.stdin.destroyed ||
        process.stdout.destroyed ||
        process.stderr.destroyed
      )
        return false;
      const tools = pi.getActiveTools();
      if (!Array.isArray(tools) || tools.length !== 0) return false;
      const settings = pi.getSettings();
      if (
        settings.cacheWarming !== "off" ||
        settings.tuiMode !== "fullscreen" ||
        settings.terminal?.hyperlinks !== false ||
        settings.terminal?.showImages !== false ||
        !Number.isSafeInteger(process.stdout.columns) ||
        !Number.isSafeInteger(process.stdout.rows) ||
        process.stdout.columns! < 64 ||
        process.stdout.rows! < 22
      )
        return false;
      return (
        ctx.sessionManager.getSessionId() === launch.session &&
        ctx.sessionManager.getSessionDir() === launch.directory &&
        realpathSync(ctx.cwd) === launch.cwd &&
        realpathSync(process.cwd()) === launch.cwd
      );
    } catch {
      return false;
    }
  };
  pi.on("session_start", async (event, ctx) => {
    if (!operatorPublicationCleared || event.reason !== "startup" || disarmed || !matches(ctx))
      return;
    try {
      const startup = await snapshotSession(ctx.sessionManager, ctx.cwd, inMemory);
      if (!startup.publicationRefusal && !disarmed && matches(ctx))
        armedRevision = startup.revision;
    } catch {
      // Cannot prove the startup transcript and current review refer to the same bytes.
    }
  });
  // A publication reviewer is review-only. Even a tool-free chat run requires a new launch.
  const disarm = () => {
    disarmed = true;
    armedRevision = undefined;
    running?.abort();
  };
  pi.on("agent_start", disarm);
  pi.on("before_provider_request", disarm);
  pi.on("session_shutdown", disarm);
  pi.registerCommand("wash", {
    description: "Offline cut and correction preview for the active saved Pi session",
    handler: async (args, ctx) => {
      if (!matches(ctx)) {
        ctx.ui.notify(
          "Relaunch with Pi 1.6.0 on macOS in a local offline fullscreen TUI using all documented restricted flags.",
          "warning",
        );
        return;
      }
      if (running) {
        ctx.ui.notify("Wash is already in progress", "warning");
        return;
      }
      const controller = new AbortController();
      running = controller;
      const interrupt = () => controller.abort();
      process.stdout.on("resize", interrupt);
      process.stdin.once("end", interrupt);
      process.stdin.once("close", interrupt);
      try {
        await runPiWash(
          args,
          {
            mode: ctx.mode,
            hasUI: ctx.hasUI,
            // Keep the host's live getters for stale-source checks.
            get cwd() {
              return ctx.cwd;
            },
            get sessionManager() {
              return ctx.sessionManager;
            },
            isIdle: () => ctx.isIdle(),
            ui: reviewUI(ctx.ui),
          },
          {
            open: (file, dir) => SessionManager.open(file, dir),
            inMemory,
            publicationHold: operatorPublicationCleared
              ? undefined
              : "the installed Pi operator profile has not been cleared for safe review before transcript rendering",
            agentDir: getAgentDir(),
            version: VERSION,
            terminal: () => ({ columns: process.stdout.columns, rows: process.stdout.rows }),
            canPublish(review, revision) {
              if (armedRevision !== revision || !matches(review)) armedRevision = undefined;
              return !disarmed && armedRevision === revision;
            },
          },
          controller.signal,
        );
      } catch (error) {
        if (controller.signal.aborted && error === controller.signal.reason)
          ctx.ui.notify("Wash review interrupted. Run /wash to review again.", "warning");
        else {
          // Native errors can include paths or untrusted text.
          const message =
            error instanceof Error && /^(?:Wash |Pi |Pi's |Expand |No )/.test(error.message)
              ? error.message
              : "Wash could not complete this review";
          ctx.ui.notify(message, "error");
        }
      } finally {
        process.stdout.off("resize", interrupt);
        process.stdin.off("end", interrupt);
        process.stdin.off("close", interrupt);
        running = undefined;
      }
    },
  });
}
