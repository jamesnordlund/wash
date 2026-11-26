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
    { signal, viewport }: Parameters<PiCommand["ui"]["select"]>[2],
    make: (
      tui: TUI,
      theme: Theme,
      keys: KeybindingsManager,
      done: (value: string | undefined) => void,
    ) => Component & Partial<Focusable>,
  ): Promise<string | undefined> {
    if (signal.aborted) return undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await ui.custom<string | undefined>(
        (tui, theme, keys, done) => {
          const component = make(tui, theme, keys, done);
          onAbort = () => done(undefined);
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
          const current = () =>
            !signal.aborted &&
            tui.terminal.columns === viewport.columns &&
            tui.terminal.rows === viewport.rows;
          let drawn = false;
          let stale = false;
          const invalidateDisplay = () => {
            if (stale) return;
            stale = true;
            queueMicrotask(() => {
              done(undefined);
              if (!signal.aborted)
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
              if (stale || !current() || width !== viewport.columns) {
                invalidateDisplay();
                return [];
              }
              const lines = component.render(width);
              drawn = true;
              return lines;
            },
            invalidate: () => component.invalidate(),
            handleInput(data: string) {
              if (!current()) invalidateDisplay();
              else if (drawn && !stale) component.handleInput?.(data);
            },
          } satisfies Component & Focusable;
        },
        { blocked: { kind: "question", message: "Wash review" } },
      );
    } finally {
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
            ...choices.map((choice, i) => `${i === selected ? "> " : "  "}${choice}`),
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
            ...(unsafeInput ? ["Unsafe input was refused. Edit the draft or press Esc."] : []),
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
            // Pi 1.6.0 delivers a complete bracketed paste as one input.
            const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data);
            const printable =
              decodeKittyPrintable(data) ??
              (data.charCodeAt(0) >= 32 && data !== "\x7f" ? data : "");
            const before = editor.getExpandedText();
            if (
              !safeReview(paste?.[1] ?? printable) ||
              (!paste && (data.includes("\x1b[200~") || data.includes("\x1b[201~")))
            ) {
              unsafeInput = true;
            } else {
              // Direct insertion bypasses Pi's paste rewriting and placeholders.
              if (paste) editor.insertTextAtCursor(paste[1]!);
              else editor.handleInput(data);
              if (editor.getExpandedText() !== before) unsafeInput = false;
            }
            tui.requestRender();
          },
        } satisfies Component & Focusable;
      }),
    async showCorrection(text, options) {
      const { viewport } = options;
      const height = reviewHeight(viewport);
      const rows = layoutRows(text, viewport.columns, visibleWidth);
      const last = Math.max(0, rows.length - height);
      await dialog(options, (tui, _theme, keys, done) => {
        let first = 0;
        return {
          render: () => [
            "Wash manual copy",
            "Copy the correction below yourself into a fresh conversation.",
            "Wash carries over no prefix and creates no session.",
            "Check the text after pasting, including whitespace and wraps.",
            `Rows ${first + 1}–${Math.min(first + height, rows.length)}/${rows.length} · ↑/↓ or Page Up/Down · Esc closes`,
            "",
            ...rows.slice(first, first + height).map((row) => row.text),
          ],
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
