import { message, type PopupLanguage, type Result } from "../core/model.ts";
import { CopyBar, type Pair } from "./copy.ts";
import { translatedMenu } from "./selection.ts";
import { UI } from "./kit.ts";
import copyCss from "./copy.css";
import popupCss from "./popup.css";

interface PopupActions {
  source: string;
  english: boolean;
  bounds?: () => { top: number; bottom: number } | undefined;
  copy: (s: string) => Promise<void>;
  translate: () => Promise<Result & { pairs?: Pair[] }>;
  translatedTerm?: (word: string, source: string) => void;
  term?: () => void;
}

export function englishPopup(language: PopupLanguage, locale?: string) {
  return language === "en" || (language === "auto" && /^en(?:-|$)/i.test(locale || ""));
}

function translationIcon(doc: Document) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = doc.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "17");
  icon.setAttribute("height", "17");
  icon.setAttribute("aria-hidden", "true");
  const shape = (d: string, fill: string, stroke = "none") => {
    const path = doc.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", fill);
    path.setAttribute("stroke", stroke);
    path.setAttribute("stroke-width", "1.55");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    icon.append(path);
  };
  shape("M9 1h12q2 0 2 2v11q0 2-2 2H9q-2 0-2-2V3q0-2 2-2", "#157760");
  shape("M15 3.8v1.6M10.8 6h8.4m-2 .1q-1.1 4-5.6 6.6m1-4.6q2 3.2 6 4.5", "none", "white");
  shape("M3 8h8q2 0 2 2v11q0 2-2 2H3q-2 0-2-2V10q0-2 2-2", "#3ba88c");
  shape("M3.8 20l3.2-9 3.2 9M5 17h4", "none", "white");
  return icon;
}

// All asynchronous updates stay inside the section originally appended by
// Zotero. A stale result must not find or modify a later popup in the document.
export class TranslationPopup {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private actions: PopupActions;
  private copies: CopyBar;
  private ui: UI;
  private busy = false;
  private original?: DOMRect;

  constructor(ui: UI, actions: PopupActions) {
    this.actions = actions;
    this.ui = ui;
    const { english, term, copy, source } = actions;
    this.copies = new CopyBar(ui, copy, english);
    this.copies.set({ source, translation: "" });
    const label = english ? "Translate" : "翻译";
    const trigger = ui.btn(
      label,
      () => this.request(),
      "toolbar-button wide-button lume-translate",
      translationIcon(ui.doc),
      label,
    );
    trigger.title = (english ? "Lume · " : "微光 · ") + label;
    this.body = ui.e("div", "lume-popup-body", trigger);
    this.body.setAttribute("aria-live", "polite");
    this.el = ui.e(
      "div",
      "lume-popup",
      ui.e("style", "", copyCss + popupCss),
      this.body,
      term && ui.btn(english ? "Add term" : "设为术语", term, "lume-term"),
    );
    this.el.lang = english ? "en" : "zh-CN";
    this.el.setAttribute("data-tabstop", "1");
  }

  get expanded() {
    return this.el.classList.contains("expanded");
  }
  get source() {
    return this.actions.source;
  }

  handleKey(e: KeyboardEvent) {
    return this.copies.handle(e);
  }

  private async request() {
    if (this.busy) return;
    this.busy = true;
    const { ui, actions, body } = this;
    const { english } = actions;
    this.original ??= this.el.closest(".selection-popup")?.getBoundingClientRect();
    body.setAttribute("aria-busy", "true");
    body.replaceChildren(ui.e("div", "lume-progress", english ? "Translating…" : "正在翻译…"));
    try {
      const { translation, warning, pairs } = await actions.translate();
      if (!this.el.isConnected) return;
      this.result(
        { source: pairs?.map((p) => p.source).join(" ") ?? actions.source, translation },
        warning,
        pairs,
      );
    } catch (e) {
      if (!this.el.isConnected) return;
      this.el.classList.add("expanded");
      const retry = ui.btn(english ? "Retry" : "重试", () => this.request(), "lume-retry");
      const error = english ? "Translation failed. Check the service in Lume." : message(e);
      body.replaceChildren(ui.e("div", "lume-error", error, retry), this.copies.el);
    } finally {
      this.busy = false;
      body.setAttribute("aria-busy", "false");
      if (this.el.isConnected) this.fit();
    }
  }

  private result(pair: Pair, warning?: string, pairs?: Pair[]) {
    const { ui, actions, body } = this;
    this.el.classList.add("expanded");
    const result = ui.e("textarea", "lume-result");
    result.readOnly = true;
    result.spellcheck = false;
    result.rows = 1;
    result.setAttribute("aria-label", actions.english ? "Translation" : "译文");
    result.value = pair.translation;
    if (actions.translatedTerm && pairs)
      result.addEventListener("contextmenu", (e) => {
        const { selectionStart: start, selectionEnd: end } = result;
        let offset = 0;
        for (const row of pairs) {
          const limit = offset + row.translation.length;
          if (start >= offset && end <= limit) {
            const word = result.value.slice(start, end).trim();
            translatedMenu(
              ui,
              e,
              word,
              () => actions.translatedTerm!(word, row.source),
              actions.copy,
              actions.english,
            );
            return;
          }
          offset = limit + 1;
        }
      });
    for (const type of ["pointerup", "dragstart"]) {
      result.addEventListener(type, (e) => e.stopPropagation());
    }
    result.addEventListener("mouseup", () => this.fit());
    this.copies.set(pair);
    body.replaceChildren(result);
    if (warning) body.append(ui.e("div", "lume-warning", warning));
    body.append(this.copies.el);
    result.style.height = result.scrollHeight + 1 + "px";
  }

  private fit() {
    const popup = this.el.closest<HTMLElement>(".selection-popup");
    const view = popup?.parentElement;
    if (!popup || !view) return;
    // Zotero positions the original button only once. Confine the expanded
    // result to this PDF pane without changing the reader's own transform.
    const bounds = view.getBoundingClientRect();
    const result = this.el.querySelector<HTMLElement>(".lume-result");
    const side = (name: string) => popup.classList.contains("page-popup-" + name + "-center");
    const range = this.actions.bounds?.();
    const vertical = side("top") || side("bottom");
    let above = side("top");
    let room = bounds.height - 24;
    if (range && vertical) {
      const up = range.top - bounds.top - 30;
      const down = bounds.bottom - range.bottom - 30;
      if ((above ? up : down) < popup.offsetHeight) above = up > down;
      room = Math.min(room, above ? up : down);
      this.el.classList.toggle("flipped", above !== side("top"));
    }
    if (result) {
      const space = room - popup.offsetHeight + result.offsetHeight;
      result.style.maxHeight = Math.max(48, Math.min(280, space)) + "px";
    }
    popup.style.removeProperty("--lume-fit");
    const box = popup.getBoundingClientRect();
    // Grow away from the selected lines and keep the arrow on its anchor.
    const dx = (this.original?.width ?? box.width) - box.width;
    const dy = (this.original?.height ?? box.height) - box.height;
    const x = side("left") ? dx : side("right") ? 0 : dx / 2;
    const y =
      range && vertical
        ? (above ? range.top - box.height - 20 : range.bottom + 20) - box.top
        : side("top")
          ? dy
          : side("bottom")
            ? 0
            : dy / 2;
    const left = Math.max(bounds.left + 10 - box.left, Math.min(x, bounds.right - box.right - 10));
    const top = Math.max(bounds.top + 10 - box.top, Math.min(y, bounds.bottom - box.bottom - 10));
    popup.style.setProperty("--lume-fit", left + "px " + top + "px");
  }
}
