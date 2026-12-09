import {
  getSelectListTheme,
  type ExtensionUIContext,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  decodeKittyPrintable,
  Editor,
  matchesKey,
  visibleWidth,
  type Component,
  type Focusable,
  type TUI,
} from "@earendil-works/pi-tui";
import { layoutRows, reviewHeight, safeReview, type PiCommand } from "./runtime/pi/command.js";

function bodyLines(body: string, width: number): string[] {
  return layoutRows(body, width, visibleWidth, " ↩").map((row) => row.text);
}

export function reviewUI(ui: ExtensionUIContext): PiCommand["ui"] {
  async function dialog(
    { signal, viewport, current: check }: Parameters<PiCommand["ui"]["select"]>[2],
    make: (
      tui: TUI,
      theme: Theme,
      keys: KeybindingsManager,
      done: (value: string | undefined) => void,
    ) => Component & Partial<Focusable>,
  ): Promise<string | undefined> {
    if (signal.aborted) return undefined;
    let onAbort: (() => void) | undefined;
    let closed = false;
    let remove!: () => void;
    const removed = new Promise<undefined>((resolve) => {
      remove = () => resolve(undefined);
    });
    try {
      const mounted = ui.custom<string | undefined>(
        (tui, theme, keys, done) => {
          const finish = (value: string | undefined) => {
            if (closed) return;
            closed = true;
            done(value);
          };
          const component = make(tui, theme, keys, finish);
          onAbort = () => finish(undefined);
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
          const fits = () =>
            tui.terminal.columns === viewport.columns && tui.terminal.rows === viewport.rows;
          const current = () => !signal.aborted && fits() && (check?.() ?? true);
          let drawn = false;
          let stale = false;
          const invalidateDisplay = (displayChanged: boolean) => {
            if (stale) return;
            stale = true;
            queueMicrotask(() => {
              if (closed) return;
              finish(undefined);
              if (!signal.aborted && displayChanged)
                ui.notify(
                  "Wash display changed; run /wash again to review the exact plan",
                  "warning",
                );
            });
          };
          return {
            capturesViewportInput: true,
            get focused() {
              return component.focused ?? false;
            },
            set focused(value) {
              if ("focused" in component) component.focused = value;
            },
            render(width: number) {
              if (closed) return [];
              if (stale || !current() || width !== viewport.columns) {
                invalidateDisplay(width !== viewport.columns || !fits());
                return [];
              }
              const lines = component.render(width);
              drawn = true;
              return lines;
            },
            invalidate: () => component.invalidate(),
            handleInput(data: string) {
              if (closed) return;
              if (!current()) invalidateDisplay(!fits());
              else if (drawn && !stale) component.handleInput?.(data);
            },
            dispose() {
              // Pi can reset the dialog without done(); don't restore its old editor on reset.
              if (closed) return;
              closed = true;
              remove();
            },
          } satisfies Component & Focusable;
        },
        { blocked: { kind: "question", message: "Wash review" } },
      );
      return await Promise.race([mounted, removed]);
    } finally {
      closed = true;
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  return {
    visibleWidth,
    notify: (text, kind) => ui.notify(text, kind),
    select: (body, choices, options) =>
      dialog(options, (tui, _theme, keys, done) => {
        let selected = 0;
        return {
          render: (width: number) => [
            ...(typeof body === "string" ? bodyLines(body, width) : body),
            "",
            ...choices.map(
              (choice, i) =>
                `${Array.isArray(body) ? "@@WASH UI " : ""}${i === selected ? "> " : "  "}${choice}`,
            ),
          ],
          handleInput(data: string) {
            if (matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel"))
              done(undefined);
            else if (keys.matches(data, "tui.select.confirm")) done(choices[selected]);
            else if (keys.matches(data, "tui.select.up"))
              selected = (selected + choices.length - 1) % choices.length;
            else if (keys.matches(data, "tui.select.down"))
              selected = (selected + 1) % choices.length;
            else return;
            tui.requestRender();
          },
          invalidate() {},
        };
      }),
    editor: (body, prefill, options) =>
      dialog(options, (tui, theme, keys, done) => {
        // Use the text-only editor, not Pi's extension editor or CustomEditor.
        // Neither the main editor nor its app-level shortcuts receive this draft.
        const editor = new Editor(tui, {
          borderColor: (text) => theme.fg("accent", text),
          selectList: getSelectListTheme(),
        });
        editor.disableSubmit = true;
        editor.setText(prefill);
        const hint = `${keys.getKeys("tui.input.submit").join("/")} review · ${keys.getKeys("tui.input.newLine").join("/")} newline · Esc cancel`;
        let unsafeInput = false;
        return {
          get focused() {
            return editor.focused;
          },
          set focused(value) {
            editor.focused = value;
          },
          render: (width: number) => [
            ...bodyLines(body, width),
            ...(safeReview(editor.getExpandedText())
              ? editor.render(width)
              : ["Unsafe input hidden. Undo it or press Esc."]),
            ...(unsafeInput
              ? ["Unsafe or oversized input refused. Edit the draft or press Esc."]
              : []),
            ...bodyLines(hint, width),
          ],
          invalidate: () => editor.invalidate(),
          handleInput(data: string) {
            if (matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel"))
              return done(undefined);
            if (
              matchesKey(data, "ctrl+g") ||
              keys.matches(data, "app.editor.external") ||
              keys.matches(data, "tui.input.copy")
            )
              return;
            if (keys.matches(data, "tui.input.submit")) {
              if (!unsafeInput) done(editor.getExpandedText());
              return;
            }
            // Pi 1.6.0 supplies one bracketed paste. Only bounded insertions reach the editor.
            const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data);
            const xterm = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
            const codepoint = Number(xterm?.[2]);
            const modifiedText =
              xterm &&
              ((Number(xterm[1]) - 1) & ~(1 | 64 | 128)) === 0 &&
              codepoint >= 32 &&
              codepoint <= 0x10ffff
                ? String.fromCodePoint(codepoint)
                : undefined;
            const insertion =
              paste?.[1] ??
              (keys.matches(data, "tui.input.newLine") ||
              data.startsWith("\n") ||
              data === "\x1b\r" ||
              data === "\x1b[13;2~" ||
              (data.includes("\x1b") && data.includes("\r"))
                ? "\n"
                : (decodeKittyPrintable(data) ??
                  modifiedText ??
                  (matchesKey(data, "shift+space")
                    ? " "
                    : data.charCodeAt(0) >= 32 && data !== "\x7f"
                      ? data
                      : undefined)));
            const before = editor.getExpandedText();
            if (
              (!paste && (data.includes("\x1b[200~") || data.includes("\x1b[201~"))) ||
              (insertion !== undefined &&
                (insertion.length + before.length > 8192 ||
                  Buffer.byteLength(before) + Buffer.byteLength(insertion) > 8192 ||
                  (before + insertion).split("\n", 121).length > 120 ||
                  !safeReview(insertion)))
            ) {
              unsafeInput = true;
            } else {
              if (paste) editor.insertTextAtCursor(insertion!);
              else if (
                !keys.matches(data, "tui.editor.yank") &&
                !keys.matches(data, "tui.editor.yankPop")
              )
                editor.handleInput(data);
              if (editor.getExpandedText() !== before) unsafeInput = false;
            }
            tui.requestRender();
          },
        } satisfies Component & Focusable;
      }),
    async showCorrection(rows, options) {
      const height = reviewHeight(options.viewport);
      const last = Math.max(0, rows.length - height);
      await dialog(options, (tui, _theme, keys, done) => {
        let first = 0;
        return {
          render: () => {
            const shown = rows.slice(first, first + height);
            const ends = shown.map((row, i) =>
              row.softWrap ? "S" : first + i === rows.length - 1 ? "E" : "L",
            );
            return [
              "@@WASH UI Copy payload yourself into a fresh conversation.",
              "@@WASH UI Check pasted wraps, whitespace and blank lines.",
              "@@WASH UI ↑/↓ or Page Up/Down · Esc closes",
              `@@WASH UI Rows ${first + 1}–${first + shown.length}/${rows.length}`,
              "@@WASH UI S=soft join, L=hard LF, E=payload end",
              `@@WASH UI Row ends: ${ends.join(" ")}`,
              ...shown.map((row) => row.text),
            ];
          },
          handleInput(data: string) {
            if (matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel"))
              return done(undefined);
            if (matchesKey(data, "up")) first--;
            else if (matchesKey(data, "down")) first++;
            else if (matchesKey(data, "pageUp")) first -= height;
            else if (matchesKey(data, "pageDown")) first += height;
            else return;
            first = Math.max(0, Math.min(last, first));
            tui.requestRender();
          },
          invalidate() {},
        };
      });
    },
  };
}
