import {
  getAgentDir,
  SessionManager,
  VERSION,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { runPiWash } from "./runtime/pi/command.js";

export default function wash(pi: ExtensionAPI) {
  let running: AbortController | undefined;
  pi.on("session_shutdown", () => running?.abort());
  pi.registerCommand("wash", {
    description: "Review, verify, and publish a corrected clone of this Pi session",
    handler: async (args, ctx) => {
      if (VERSION !== "1.6.0") {
        ctx.ui.notify("Wash requires Pi 1.6.0", "warning");
        return;
      }
      if (running) {
        ctx.ui.notify("Wash is already in progress", "warning");
        return;
      }
      const controller = new AbortController();
      running = controller;
      const resize = () => controller.abort();
      process.stdout.on("resize", resize);
      try {
        const model = ctx.model;
        await runPiWash(
          args,
          ctx,
          {
            open: (file, dir) => SessionManager.open(file, dir),
            defaultSessions: join(getAgentDir(), "sessions"),
            audit: { directory: join(getAgentDir(), "wash-audits"), version: VERSION },
            terminal: () => ({ columns: process.stdout.columns, rows: process.stdout.rows }),
            complete: model
              ? (messages, signal) =>
                  ctx.modelRegistry.complete(model, messages, { signal, maxTokens: 256 })
              : undefined,
          },
          controller.signal,
        );
      } catch (error) {
        if (controller.signal.aborted && error === controller.signal.reason)
          ctx.ui.notify("Wash cancelled; no clone published", "warning");
        else {
          // Native filesystem/provider errors can include sensitive paths or untrusted text.
          const message =
            error instanceof Error && /^(?:Wash |Pi |Pi's |Expand |No )/.test(error.message)
              ? error.message
              : "Wash could not verify a clone";
          ctx.ui.notify(message, "error");
        }
      } finally {
        process.stdout.off("resize", resize);
        running = undefined;
      }
    },
  });
}
