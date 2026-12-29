import { sourceOf, type Line } from "../core/model.ts";
import type { UI } from "./kit.ts";

export const modes = ["source", "translation", "both"] as const;
type Mode = (typeof modes)[number];
export type Pair = { source: string; translation: string };

export function pairOf(lines: Line[]): Pair {
  return {
    source: lines.map(sourceOf).join(lines[0]?.target === "en" ? "" : " "),
    translation: lines.every((l) => l.translation)
      ? lines.map((l) => l.translation).join("\n")
      : "",
  };
}

export function copyText(pair: Pair, mode: Mode) {
  if (mode === "source") return pair.source;
  if (!pair.translation) return "";
  return mode === "both" ? pair.source + "\n\n" + pair.translation : pair.translation;
}

export function isMac(doc: Document) {
  return /Mac/i.test(doc.defaultView?.navigator.platform || "");
}

export function shortcut(index: number, mac: boolean) {
  return (mac ? "⌘⌥" : "Ctrl+Shift+") + (index + 1);
}

export function keyMode(e: KeyboardEvent, mac: boolean) {
  // Zotero already uses Ctrl+Alt+1/2/3 for native annotations.
  if (e.defaultPrevented || e.repeat || e.isComposing) return;
  const match = mac
    ? e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey
    : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  if (!match) return;
  const target = e.composedPath()[0] as HTMLElement | undefined;
  if (
    target?.isContentEditable ||
    target?.closest?.("input,select,textarea:not(.lume-result),[contenteditable=true]")
  )
    return;
  const digit = /^(?:Digit|Numpad)([123])$/.exec(e.code)?.[1] ?? e.key;
  if (/^[123]$/.test(digit)) return modes[Number(digit) - 1];
}

export class CopyBar {
  readonly el: HTMLElement;
  private readonly mac: boolean;
  private readonly buttons: HTMLButtonElement[];
  private readonly copy: (text: string) => Promise<void>;
  private readonly english: boolean;
  private pair: Pair = { source: "", translation: "" };
  private timer?: ReturnType<typeof setTimeout>;
  private feedback: HTMLElement;

  constructor(ui: UI, copy: (text: string) => Promise<void>, english = false) {
    this.mac = isMac(ui.doc);
    this.copy = copy;
    this.english = english;
    this.el = ui.e("div", "lume-copy");
    this.el.classList.toggle("mac", this.mac);
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", english ? "Copy" : "复制");
    this.feedback = ui.e("span", "lume-copied");
    this.feedback.setAttribute("role", "status");
    this.feedback.hidden = true;
    const labels = english ? ["Source", "Translation", "Both"] : ["原文", "译文", "双语"];
    this.buttons = modes.map((mode, i) => {
      const name = english ? "Copy " + labels[i].toLowerCase() : "复制" + labels[i];
      const hint = shortcut(i, this.mac);
      const b = ui.btn(
        name,
        () => this.write(mode),
        "lume-copy-action",
        ui.e("span", "", labels[i]),
        ui.e("kbd", "", hint),
      );
      b.title = name + "  " + hint;
      b.setAttribute("aria-keyshortcuts", (this.mac ? "Meta+Alt+" : "Control+Shift+") + (i + 1));
      b.disabled = true;
      return b;
    });
    this.el.append(ui.icon("copy", 14), ...this.buttons, this.feedback);
  }

  set(pair: Pair) {
    if (pair.source === this.pair.source && pair.translation === this.pair.translation) return;
    this.pair = pair;
    this.feedback.hidden = true;
    this.buttons.forEach((button, i) => {
      button.disabled = !copyText(pair, modes[i]);
    });
  }

  get source() {
    return this.pair.source;
  }

  private async write(mode: Mode) {
    const pair = this.pair;
    const text = copyText(pair, mode);
    if (!text) return;
    let result = this.english ? "Copied" : "已复制";
    try {
      await this.copy(text);
    } catch {
      result = this.english ? "Copy failed" : "复制失败，请手动复制";
    }
    if (this.pair !== pair || !this.el.isConnected) return;
    clearTimeout(this.timer);
    this.feedback.textContent = result;
    this.feedback.hidden = false;
    this.timer = setTimeout(() => {
      this.feedback.hidden = true;
    }, 1100);
  }

  handle(e: KeyboardEvent) {
    const mode = keyMode(e, this.mac);
    if (!mode || !copyText(this.pair, mode)) return false;
    e.preventDefault();
    e.stopPropagation();
    void this.write(mode);
    return true;
  }
}
