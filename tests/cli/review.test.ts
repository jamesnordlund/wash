import { EventEmitter } from "node:events";
import process from "node:process";
import { afterEach, expect, it, vi } from "vitest";
import { quote, renderReview, safeReview } from "../../src/review.js";
import { reviewTerminal } from "../../src/cli/review.js";

vi.mock("node:process", () => ({
  default: Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    }),
    stdout: Object.assign(new EventEmitter(), {
      isTTY: true,
      write: vi.fn((_line: string, flushed?: () => void) => {
        flushed?.();
        return true;
      }),
      columns: 80,
      rows: 24,
    }),
  }),
}));
const review = {
  workspace: "/private\nWorkspace: fake\u001b[2J",
  source: "source",
  cuts: [
    { id: "A", retained: 'user "ask"; assistant "A"', omitted: 'user "next"' },
    { id: "B", retained: 'user "next"; assistant "B"', omitted: null },
  ],
};
const input = (...parts: string[]) => {
  for (const part of parts) process.stdin.emit("data", Buffer.from(part));
};
const output = () =>
  vi
    .mocked(process.stdout.write)
    .mock.calls.map(([line]) => line)
    .join("");
const reviewKey = "\x12";
const confirmKey = "\x06";

afterEach(() => {
  expect(process.stdin.listenerCount("data")).toBe(0);
  expect(process.stdout.listenerCount("resize")).toBe(0);
  expect(process.listenerCount("exit")).toBe(0);
  vi.clearAllMocks();
});

it("quotes hostile fields, empty lines, spaces, and tail without changing D", () => {
  const correction = ' --flag "x" \n\nend \n';
  expect(renderReview(review, { cutId: "B", correction })).toContain(
    ['" --flag \\"x\\" "', '""', '"end "', '""'].join("\n"),
  );
  const rendered = renderReview(review, { cutId: "B", correction });
  expect(rendered).toContain("First omitted: none");
  expect(rendered).not.toContain("\x1b");
  expect(rendered).toContain("\\nWorkspace: fake");
  expect(quote("\u202e\u009b")).toBe('"\\u202e\\u009b"');
  expect(safeReview("bad\u200b")).toBe(false);
  expect(() => renderReview(review, { cutId: "A", correction: " \n " })).toThrow();
});

it("browses, edits, and requires a fresh key after reviewing every page", async () => {
  const result = reviewTerminal("codex", review, new AbortController().signal);
  input("p", "\r", "\x1b[20", "0~  --hi\n\n", "x \x1b[201~", "\r", reviewKey);
  expect(output()).toContain("First omitted: user");
  expect(output()).toContain("Fork and send");
  const confirmed = output();
  input("e", "\x15", "new", "\r", "x".repeat(2200), reviewKey);
  const pages = () => output().split("Fork and send").length;
  expect(pages()).toBe(2);
  expect(output()).toContain("↩");
  input(confirmKey);
  for (let i = 0; i < 10 && pages() === 2; i++) input("n");
  expect(pages()).toBe(3);
  input(confirmKey);
  expect(confirmed).toContain("process arguments");
  expect(confirmed).toContain("attachments may survive");
  expect(confirmed).toContain("removes the copied goal only on the fork");
  expect(confirmed).toContain("submit immediately");
  expect(confirmed).toContain("native permissions");
  expect(confirmed).toContain("automatic approvals");
  expect(confirmed).not.toContain("Wash refuses");
  expect(await result).toEqual({ cutId: "A", correction: "new\n" + "x".repeat(2200) });
  expect(process.stdin.setRawMode).toHaveBeenLastCalledWith(false);
  expect(process.stdin.pause).toHaveBeenCalled();
});

it.each(["/compact", " !cmd", "\n!cmd", "later!", "--flag\n@x λ"])(
  "blocks only first-character Codex shell escapes, then permits %j unchanged",
  async (correction) => {
    const result = reviewTerminal("codex", review, new AbortController().signal);
    input("\r", "!cmd", reviewKey);
    const blocked = output();
    input("\x15", correction, reviewKey, confirmKey, "\x03");
    expect(blocked).not.toContain("Fork and send");
    expect(blocked).toContain("shell");
    expect(await result).toEqual({ cutId: "B", correction });
  },
);

it.each(["/compact", " \n !echo", "anything@file"])(
  "blocks Claude syntax %s before confirmation",
  async (text) => {
    const result = reviewTerminal("claude", review, new AbortController().signal);
    input("\r", text, reviewKey);
    expect(output()).not.toContain("Fork and send");
    input("\x15", "--literal", reviewKey);
    expect(output()).toContain("process arguments");
    input(confirmKey);
    expect(await result).toEqual({ cutId: "B", correction: "--literal" });
  },
);

it.each([
  ["\x1b[200~unsafe", reviewKey, confirmKey, "\x1b[201~"],
  ["safe", reviewKey, "\x1b[20", "0~", confirmKey, "\x1b[201~"],
  ["safe", reviewKey + confirmKey],
  ["bad\u202e"],
])("never treats pasted or queued controls as confirmation: %j", async (...chunks) => {
  const result = reviewTerminal("codex", review, new AbortController().signal);
  input("\r", ...chunks, "\x03");
  expect(await result).toBeUndefined();
  expect(process.stdin.setRawMode).toHaveBeenLastCalledWith(false);
});

it.each(["\x03" + confirmKey, "x\x04", "q" + confirmKey])(
  "cancels a mixed command %j even before a fresh confirmation",
  async (chunk) => {
    const result = reviewTerminal("codex", review, new AbortController().signal);
    input("\r", "draft", reviewKey, chunk, confirmKey);
    expect(await result).toBeUndefined();
    expect(process.stdin.setRawMode).toHaveBeenLastCalledWith(false);
  },
);

it("refuses confirmation queued before the review page reaches the terminal", async () => {
  const result = reviewTerminal("claude", review, new AbortController().signal);
  input("\r", "draft");
  vi.mocked(process.stdout.write).mockReturnValueOnce(false);
  input(reviewKey, confirmKey, "q");
  expect(await result).toBeUndefined();
});

it("does not share its raw terminal with another review", async () => {
  const stop = new AbortController();
  const first = reviewTerminal("claude", review, stop.signal);
  await expect(reviewTerminal("codex", review, stop.signal)).rejects.toThrow();
  stop.abort();
  expect(await first).toBeUndefined();
  expect(process.stdin.setRawMode).toHaveBeenCalledTimes(2);
});

it.each(["cancel", "resize", "abort", "error"])("restores the terminal on %s", async (action) => {
  const stop = new AbortController();
  const result = reviewTerminal("claude", review, stop.signal);
  if (action === "resize") process.stdout.emit("resize");
  if (action === "abort") stop.abort();
  if (action === "error") process.stdin.emit("error", new Error("synthetic"));
  input("\x03");
  expect(await result).toBeUndefined();
  expect(process.stdin.setRawMode).toHaveBeenLastCalledWith(false);
  expect(output()).toContain("\x1b[?2004l");
});
