import {
  getSelectListTheme,
  type ExtensionUIContext,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  decodeKittyPrintable,
  Editor,
  isKeyRepeat,
  matchesKey,
  visibleWidth,
  type Component,
  type Focusable,
  type TUI,
} from "@earendil-works/pi-tui";
import { renderReview, safeReview, type Choice, type Review } from "../../dist/review.js";

const graphemes = new Intl.Segmenter();
const wrap = " ↩";

function layoutRows(text: string, width: number): string[] {
  if (!safeReview(text)) throw new Error("Unsafe display text");
  const limit = width - visibleWidth(wrap);
  return text.split("\n").flatMap((line) => {
    const rows: string[] = [];
    let remaining = visibleWidth(line);
    let start = 0;
    let cells = 0;
    if (remaining > width) {
      for (const { segment, index } of graphemes.segment(line)) {
        const size = visibleWidth(segment);
        if (cells + size > limit) {
          if (index === start) throw new Error("Grapheme exceeds display width");
          rows.push(line.slice(start, index) + wrap);
          remaining -= cells;
          start = index;
          if (remaining <= width) break;
          cells = 0;
        }
        cells += size;
      }
    }
    rows.push(line.slice(start));
    return rows;
  });
}

function reviewHeight(columns: number, rows: number) {
  if (!Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns < 40 || rows < 14)
    throw new Error("Wash needs room for a page and controls");
  return Math.min(rows - 7, 16);
}

export async function reviewUI(
  ui: ExtensionUIContext,
  review: Review,
  signal: AbortSignal,
): Promise<Choice | undefined> {
  let viewport: { columns: number; rows: number } | undefined;
  async function dialog(
    make: (
      tui: TUI,
      theme: Theme,
      keys: KeybindingsManager,
      done: (value?: string) => void,
    ) => Component & Partial<Focusable>,
  ): Promise<string | undefined> {
    if (signal.aborted) return;
    let onAbort: (() => void) | undefined;
    try {
      return await ui.custom<string | undefined>(
        (tui, theme, keys, done) => {
          const { columns, rows } = (viewport ??= {
            columns: tui.terminal.columns,
            rows: tui.terminal.rows,
          });
          const current = () =>
            !signal.aborted && tui.terminal.columns === columns && tui.terminal.rows === rows;
          const component = make(tui, theme, keys, done);
          onAbort = () => done(undefined);
          if (!current()) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
          let drawn = false;
          return {
            capturesViewportInput: true,
            get focused() {
              return component.focused ?? false;
            },
            set focused(value) {
              component.focused = value;
            },
            render(width: number) {
              if (current() && width === columns) {
                const lines = component.render(width);
                if (lines.length <= rows && lines.every((line) => visibleWidth(line) <= width)) {
                  drawn = true;
                  return lines;
                }
              }
              drawn = false;
              queueMicrotask(() => done(undefined));
              return [];
            },
            invalidate: () => component.invalidate(),
            handleInput(data: string) {
              if (
                !current() ||
                matchesKey(data, "escape") ||
                matchesKey(data, "ctrl+c") ||
                keys.matches(data, "tui.select.cancel")
              )
                return done(undefined);
              if (drawn) component.handleInput?.(data);
            },
          } satisfies Component & Focusable;
        },
        {
          overlay: true,
          overlayOptions: { width: "100%" },
          blocked: { kind: "question", message: "Wash review" },
        },
      );
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  async function select(title: string, body: string, actions: string[]) {
    let lines: string[] | undefined;
    for (let page = 0; ; page++) {
      const choice = await dialog((tui, _theme, keys, done) => {
        const { columns, rows } = tui.terminal;
        const height = reviewHeight(columns, rows);
        lines ??= layoutRows(body, columns);
        const count = Math.ceil(lines.length / height);
        const content = lines.slice(page * height, (page + 1) * height);
        const choices = ["Cancel", ...(page + 1 === count ? actions : ["Continue review"])];
        let selected = 0;
        let shown: number | undefined;
        return {
          render() {
            shown = selected;
            return [
              `${title} · ${page + 1}/${count}`,
              ...content,
              "",
              ...choices.map((choice, i) => `${i === selected ? "> " : "  "}${choice}`),
            ];
          },
          handleInput(data: string) {
            if (data.includes("\x1b[200~") || data.includes("\x1b[201~")) return;
            if (keys.matches(data, "tui.select.confirm")) {
              if (shown === selected && !isKeyRepeat(data)) done(choices[selected]);
              return;
            }
            if (keys.matches(data, "tui.select.up"))
              selected = (selected + choices.length - 1) % choices.length;
            else if (keys.matches(data, "tui.select.down"))
              selected = (selected + 1) % choices.length;
            else return;
            tui.requestRender();
          },
          invalidate() {},
        };
      });
      if (choice !== "Continue review") return choice;
    }
  }

  let cursor = review.cuts.length - 1;
  for (;;) {
    const cut = review.cuts[cursor]!;
    const selected = await select(
      `Wash turn ${cursor + 1}/${review.cuts.length}`,
      `Keep through: ${cut.retained}\nFirst omitted: ${cut.omitted ?? "none"}`,
      [
        "Use this cut",
        ...(cursor > 0 ? ["Previous turn"] : []),
        ...(cursor + 1 < review.cuts.length ? ["Next turn"] : []),
      ],
    );
    if (selected === "Previous turn") cursor--;
    else if (selected === "Next turn") cursor++;
    else if (selected === "Use this cut") break;
    else return;
  }

  let draft = "";
  for (;;) {
    const correction = await dialog((tui, theme, keys, done) => {
      const editor = new Editor(tui, {
        borderColor: (text) => theme.fg("accent", text),
        selectList: getSelectListTheme(),
      });
      editor.disableSubmit = true;
      editor.setText(draft);
      const hint = `${keys.getKeys("tui.input.submit").join("/")} review · ${keys.getKeys("tui.input.newLine").join("/")} newline · Esc cancel`;
      const hints = layoutRows(hint, tui.terminal.columns);
      let unsafeInput = false;
      return {
        get focused() {
          return editor.focused;
        },
        set focused(value) {
          editor.focused = value;
        },
        render: (width: number) => [
          "Wash: write the full correction",
          ...(safeReview(editor.getExpandedText())
            ? editor.render(width)
            : ["Unsafe input hidden"]),
          ...(unsafeInput ? ["Unsafe input refused. Edit or cancel."] : []),
          ...hints,
        ],
        invalidate: () => editor.invalidate(),
        handleInput(data: string) {
          if (
            matchesKey(data, "ctrl+g") ||
            keys.matches(data, "app.editor.external") ||
            keys.matches(data, "tui.input.copy")
          )
            return;
          const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data);
          const printable =
            decodeKittyPrintable(data) ?? (data.charCodeAt(0) >= 32 && data !== "\x7f" ? data : "");
          const before = editor.getExpandedText();
          if (
            !safeReview(paste?.[1] ?? printable) ||
            (!paste && (data.includes("\x1b[200~") || data.includes("\x1b[201~")))
          ) {
            unsafeInput = true;
          } else if (!paste && keys.matches(data, "tui.input.submit")) {
            if (!unsafeInput && safeReview(before) && before.trim()) done(before);
            else ui.notify("Enter a safe, nonblank correction or cancel.", "warning");
          } else {
            // Bypass paste rewriting and placeholders, preserving exact multiline input.
            if (paste) editor.insertTextAtCursor(paste[1]!);
            else editor.handleInput(data);
            if (editor.getExpandedText() !== before) unsafeInput = false;
          }
          tui.requestRender();
        },
      } satisfies Component & Focusable;
    });
    if (correction === undefined) return;
    draft = correction;
    const choice = { cutId: review.cuts[cursor]!.id, correction };
    const action = await select("Wash review", renderReview(review, choice), [
      "Fork and send",
      "Edit",
    ]);
    if (action === "Fork and send" && !signal.aborted) return choice;
    if (action !== "Edit") return;
  }
}
