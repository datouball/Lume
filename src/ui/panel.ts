import { type Host } from "./host.ts";
import { selectedText, translatedMenu } from "./selection.ts";
import { UI } from "./kit.ts";
import { CopyBar, pairOf } from "./copy.ts";
import copyCss from "./copy.css";
import { Menus } from "./menus.ts";
import { type Change } from "../core/book.ts";
import { message, serviceName, sourceOf, type Line } from "../core/model.ts";
import css from "./reader.css";

type Row = { node: HTMLElement; signature: string };

export class Panel {
  host: Host;
  ui: UI;
  menus: Menus;
  root: ShadowRoot;
  surface: HTMLElement;
  private toolbar: HTMLElement;
  private pages: HTMLElement;
  private footer: HTMLElement;
  private copies: CopyBar;
  private selection: string[];
  private history = false;
  private alerts: HTMLElement;
  private toastEl: HTMLElement;
  private hideTimer?: ReturnType<typeof setTimeout>;
  private flashTimer?: ReturnType<typeof setTimeout>;
  private unsubscribe: () => void;
  private rows = new Map<string, Row>();
  private groups = new Map<string, HTMLElement>();
  private active?: string;
  private withinSelection = false;
  private toolbarKey = "";
  private disposed = false;
  private resize?: (width: number, commit: boolean) => void;
  constructor(parent: HTMLElement, host: Host, resize?: (width: number, commit: boolean) => void) {
    this.resize = resize;
    this.root = parent.shadowRoot || parent.attachShadow({ mode: "open" });
    this.host = host;
    const ui = (this.ui = new UI(parent.ownerDocument, (e) => this.toast(message(e))));
    this.selection = host.book.lastSelection();
    this.copies = new CopyBar(ui, host.copy);
    this.toastEl = ui.e("div", "toast");
    this.toastEl.hidden = true;
    this.toastEl.setAttribute("role", "status");
    this.toolbar = ui.e("header", "bar");
    this.pages = ui.e("main", "pages");
    this.pages.setAttribute("aria-label", "本次选区");
    this.pages.tabIndex = 0;
    this.alerts = ui.e("div", "alerts");
    this.footer = ui.e("footer", "foot");
    const area = ui.e(
      "div",
      "area",
      this.toolbar,
      this.pages,
      this.copies.el,
      this.alerts,
      this.footer,
    );
    this.menus = new Menus(
      ui,
      host,
      (s) => this.toast(s),
      () => {
        area.inert = this.menus.open;
        if (this.menus.open) this.host.hover();
        else this.render();
      },
    );
    this.surface = ui.e(
      "div",
      "reader",
      area,
      this.menus.layer,
      this.toastEl,
      resize && this.separator(),
    );
    this.surface.setAttribute("lang", "zh-CN");
    this.surface.dir = "ltr";
    this.root.replaceChildren(ui.e("style", "", copyCss + css), this.surface);
    this.pages.addEventListener("click", (e) => {
      if (!(e.target as Element)?.closest(".sentence,button")) this.clearFocus();
    });
    this.surface.addEventListener("keydown", (e) => {
      // Prevent Zotero single-key commands from consuming text input.
      if ((e.target as HTMLElement).matches("input, textarea, select")) e.stopPropagation();
      else this.handleKey(e);
      if (e.key === "Escape" && !this.menus.open) this.clearFocus();
    });
    this.unsubscribe = host.book.watch((change) => this.render(change));
    this.render({ focus: host.book.paper.lastId ?? this.selection[0] });
  }
  get context(): readonly string[] {
    return this.selection;
  }
  get source() {
    return this.copies.source;
  }

  handleKey(e: KeyboardEvent) {
    if (this.disposed || this.menus.open || this.copies.el.hidden) return false;
    return this.copies.handle(e);
  }

  private updateCopies() {
    const ids =
      (this.history || this.withinSelection) && this.active && this.host.book.line(this.active)
        ? [this.active]
        : this.selection;
    const lines = ids.map((id) => this.host.book.line(id)).filter((l): l is Line => !!l);
    this.copies.el.hidden = !lines.length;
    this.copies.set(pairOf(lines));
  }

  private toggleHistory() {
    this.history = !this.history;
    this.host.hover();
    this.pages.scrollTop = 0;
    this.render({ focus: this.selection[0] ?? this.host.book.paper.lines[0]?.id });
  }
  private separator() {
    const s = this.ui.e("div", "separator");
    s.setAttribute("role", "separator");
    s.setAttribute("aria-label", "调整微光宽度");
    s.setAttribute("aria-orientation", "vertical");
    s.setAttribute("aria-valuemin", "0");
    s.setAttribute("aria-valuemax", "100");
    s.tabIndex = 0;
    const describe = () => {
      const w = this.surface.clientWidth;
      const container = this.root.host.parentElement;
      const total = this.host.demo ? container?.parentElement?.clientWidth : container?.clientWidth;
      if (total) s.setAttribute("aria-valuenow", String(Math.round((100 * w) / total)));
      s.setAttribute("aria-valuetext", w + " 像素");
    };
    s.addEventListener("focus", describe);
    s.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      this.resize?.(this.surface.clientWidth + (e.key === "ArrowLeft" ? 20 : -20), true);
      describe();
    });
    s.title = "拖动调整宽度，双击恢复自动宽度";
    s.addEventListener("dblclick", () => {
      this.resize?.(0, true);
      describe();
    });
    s.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      s.setPointerCapture(e.pointerId);
      const x = e.clientX,
        w = this.surface.clientWidth;
      s.classList.add("drag");
      const move = (ev: PointerEvent) => this.resize?.(w + x - ev.clientX, false);
      const end = () => {
        s.classList.remove("drag");
        s.removeEventListener("pointermove", move);
        this.resize?.(this.surface.clientWidth, true);
        describe();
      };
      s.addEventListener("pointermove", move);
      s.addEventListener("lostpointercapture", end, { once: true });
    });
    return s;
  }
  toast(text: string) {
    if (this.disposed) return;
    this.toastEl.textContent = text;
    this.toastEl.hidden = false;
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.toastEl.hidden = true;
    }, 3500);
  }
  dispose() {
    this.disposed = true;
    this.unsubscribe();
    clearTimeout(this.hideTimer);
    clearTimeout(this.flashTimer);
    this.host.hover();
    this.rows.clear();
    this.groups.clear();
    this.root.replaceChildren();
  }
  clearFocus() {
    this.host.hover();
    this.active = undefined;
    this.withinSelection = false;
    this.updateCopies();
    this.pages
      .querySelectorAll(".current,.flash")
      .forEach((el) => el.classList.remove("current", "flash"));
  }
  private reveal(id: string, withinSelection = false) {
    this.withinSelection = withinSelection;
    this.pages
      .querySelectorAll(".current,.flash")
      .forEach((el) => el.classList.remove("current", "flash"));
    const el = this.rows.get(id)?.node;
    this.active = id;
    if (!el) return;
    this.updateCopies();
    el.classList.add("current", "flash");
    const r = el.getBoundingClientRect(),
      bounds = this.pages.getBoundingClientRect();
    if (r.top < bounds.top + 10 || r.bottom > bounds.bottom - 10) {
      this.pages.scrollTop += r.top - bounds.top - Math.max(18, (bounds.height - r.height) * 0.36);
    }
    clearTimeout(this.flashTimer);
    if (withinSelection) return;
    this.flashTimer = setTimeout(() => {
      this.rows.get(id)?.node.classList.remove("flash");
    }, 2300);
  }
  private controls() {
    const { ui, host } = this;
    const p = host.settings();
    const engine = host.demo ? "离线试读" : serviceName(p);
    const key = JSON.stringify([engine, p.autoSelect]);
    if (key === this.toolbarKey) return;
    this.toolbarKey = key;
    const engineBtn = ui.btn(
      "切换翻译引擎",
      () => this.menus.engine(),
      "engine",
      ui.e("span", "", engine),
      ui.icon("down", 13),
    );
    engineBtn.title = engine + " · 切换翻译引擎";
    const aa = ui.btn("阅读样式", () => this.menus.appearance(), "icon aa", "Aa");
    const more = ui.iconButton("更多", "more", () => this.menus.more());
    for (const b of [engineBtn, aa, more]) b.setAttribute("aria-haspopup", "dialog");
    const brand = ui.e("div", "brand", ui.icon("mark", 22), ui.e("h1", "", "译文"));
    brand.title = "Lume · 微光";
    this.toolbar.replaceChildren(
      brand,
      ui.e("span", "grow"),
      engineBtn,
      ui.e("i", "bar-divider"),
      aa,
      more,
      ui.iconButton("收起微光", "fold", () => host.close(), "collapse"),
    );
  }
  private empty() {
    const { ui, host } = this;
    const need = !host.flags().provider && !host.settings().engine.startsWith("ai:") && !host.demo;
    const manual = !host.settings().autoSelect || host.flags().auto;
    const desc = host.demo
      ? "点击左侧任意例句，试读对应的中文译文。"
      : manual
        ? "划选 PDF 文字，点击绿色图标旁的「翻译」或 Translate。"
        : "划选左侧 PDF 正文，这里会显示本次选区的译文。";
    return ui.e(
      "div",
      "empty",
      ui.illustration(),
      ui.e("h2", "", need ? "选择翻译服务" : "从一句话开始"),
      ui.e("p", "", need ? "请启用 Translate for Zotero，或添加自己的 AI 服务。" : desc),
      need
        ? ui.btn("配置翻译服务", () => this.menus.services(), "primary")
        : ui.btn(
            "阅读说明",
            () => this.menus.help(),
            "text-action",
            "阅读说明",
            ui.icon("next", 12),
          ),
    );
  }
  private row(l: Line) {
    const { ui, host } = this;
    const { book } = host;
    const busy = book.pending.has(l.id);
    const error = book.errors.get(l.id);
    const saved = book.isSaved(l.id);
    const stale = book.stale(l);
    const signature = JSON.stringify([
      l.translation,
      l.sourceOverride,
      busy,
      error,
      saved,
      stale,
      l.warning,
      l.edited,
      l.service,
    ]);
    const prev = this.rows.get(l.id);
    if (prev?.signature === signature) return prev.node;
    const node = ui.e("article", "sentence");
    node.dataset.id = l.id;
    if (l.id === this.active) {
      node.classList.add("current");
      if (prev?.node.classList.contains("flash")) node.classList.add("flash");
    }
    const body = ui.e("div", "body");
    body.setAttribute("role", "button");
    body.tabIndex = 0;
    body.title = "单击定位原文，双击编辑原文与译文";
    const back = () => {
      this.reveal(l.id);
      if (this.history) this.selection = [l.id];
      book.remember(l.id, this.selection);
      host.navigate(l);
    };
    body.addEventListener("click", (e) => {
      const selection = this.ui.doc.getSelection();
      if (
        e.detail > 1 ||
        (selection &&
          !selection.isCollapsed &&
          selection.anchorNode &&
          body.contains(selection.anchorNode))
      )
        return;
      back();
    });
    body.addEventListener("dblclick", () => this.menus.edit(l));
    body.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        back();
      }
    });
    // A long document should not allocate five hidden buttons and their SVGs
    // per sentence. Keep the actions keyboard-accessible while the row is focused.
    const showTools = () => {
      if (!node.querySelector(".tools")) node.append(this.actions(l, saved, busy));
    };
    node.addEventListener("pointerenter", () => {
      showTools();
      host.hover(l);
    });
    node.addEventListener("pointerleave", () => {
      if (!node.matches(":focus-within")) node.querySelector(".tools")?.remove();
      host.hover();
    });
    node.addEventListener("focusin", showTools);
    node.addEventListener("focusout", (e) => {
      if (!node.matches(":hover") && !node.contains(e.relatedTarget as Node | null))
        node.querySelector(".tools")?.remove();
    });
    if (l.translation) {
      const label = ui.e("span", "translated");
      // Keep the last few Han characters with their punctuation without adding
      // invisible characters to selection, annotation or clipboard text.
      const tail = l.translation.match(/[\p{Script=Han}]{5,6}[。？！…，、：」”’）】》]*$/u);
      if (tail && tail.index && tail.index > 4) {
        label.append(l.translation.slice(0, tail.index), ui.e("span", "tail", tail[0]));
      } else label.textContent = l.translation;
      if (l.target !== "en")
        label.addEventListener("contextmenu", (e) => {
          const word = selectedText(label);
          translatedMenu(
            ui,
            e,
            word,
            () => this.menus.translatedTerm(word, sourceOf(l)),
            host.copy,
          );
        });
      body.append(label);
    } else if (busy || !error) body.append(ui.e("span", "skeleton", ui.e("i"), ui.e("i")));
    else body.append(ui.e("span", "failed-source", sourceOf(l)));
    node.append(body);
    if (saved) {
      const savedIcon = ui.e("span", "saved", ui.icon("save", 13));
      savedIcon.title = "已保存为批注";
      node.append(savedIcon);
    }
    const details = [];
    if (l.grouped) details.push("定位到整段");
    if (busy && l.translation) details.push("正在重译…");
    if (l.sourceOverride) details.push("原文已修订");
    if (l.edited) details.push("已修订");
    if (stale) details.push("术语已变更");
    if (l.warning) details.push(l.warning);
    if (details.length)
      node.append(
        ui.e(
          "div",
          "detail",
          details.join(" · "),
          stale && !busy && ui.btn("更新", () => book.translate(l, false), "inline"),
        ),
      );
    if (error)
      node.append(
        ui.e(
          "div",
          "error",
          l.translation ? error + " 已保留上次译文。" : error,
          ui.btn("重试", () => this.menus.retry(l), "inline"),
          ui.btn("手动编辑", () => this.menus.edit(l), "inline"),
        ),
      );
    if (prev?.node.matches(":hover")) showTools();
    this.rows.set(l.id, { signature, node });
    return node;
  }
  private actions(l: Line, saved: boolean, busy: boolean) {
    const { ui, host } = this;
    const save = ui.iconButton(
      saved ? "已保存为批注" : "保存高亮和译文",
      "save",
      async () => {
        if (host.flags().comment) {
          this.menus.settings();
          return;
        }
        await host.book.save(l);
      },
      saved ? "filled" : "",
    );
    save.disabled = saved || !l.translation || busy;
    const copy = ui.iconButton("复制本句译文", "copy", async () => {
      await host.copy(l.translation);
      this.toast("译文已复制");
    });
    copy.disabled = !l.translation;
    const retry = ui.iconButton("重新翻译", "retry", () => this.menus.retry(l));
    retry.disabled = busy;
    return ui.e(
      "div",
      "tools",
      save,
      copy,
      ui.iconButton("编辑译文", "edit", () => this.menus.edit(l)),
      retry,
      ui.iconButton("移除本句", "trash", () => this.menus.clearLine(l)),
    );
  }
  private footerContent() {
    const { host, ui } = this;
    const p = host.settings();
    const { terms, lines } = host.book.paper;
    const count = lines.filter((l) => l.translation).length;
    const n = this.history
        ? host.book.pending.size
        : this.selection.filter((id) => host.book.pending.has(id)).length,
      flags = host.flags();
    const line = host.book.storageError ? "缓存未保存" : n ? `翻译中 · ${n} 句` : "";
    const auto = p.autoSelect && !flags.auto;
    const button = ui.iconButton(
      auto ? "暂停划选翻译" : "恢复划选翻译",
      auto ? "paused" : "play",
      () => {
        if (flags.auto) {
          this.menus.settings();
          return;
        }
        host.configure({ autoSelect: !p.autoSelect });
        this.toast(!p.autoSelect ? "划选后将自动翻译" : "已暂停自动划译");
      },
    );
    const footerKey = JSON.stringify([
      line,
      auto,
      terms.length,
      flags.auto,
      p.autoSelect,
      this.history,
      count,
    ]);
    if (footerKey !== this.footer.dataset.key) {
      this.footer.dataset.key = footerKey;
      this.footer.replaceChildren(
        ui.btn(
          "本篇术语",
          () => this.menus.glossary(),
          "terms",
          ui.icon("book", 15),
          "术语",
          ui.e("span", "number", String(terms.length)),
        ),
        ui.e("span", "grow"),
        ui.e("span", "summary", line || (!auto ? "已暂停" : "")),
        count
          ? ui.btn(
              this.history ? "返回本次选区" : "查看本篇译文",
              () => this.toggleHistory(),
              "history",
              ui.icon(this.history ? "back" : "history", 15),
              this.history ? "返回" : "历史 " + count,
            )
          : "",
        button,
      );
    }
    const issue =
      flags.auto && p.autoSelect
        ? "原插件已开启划选翻译"
        : flags.comment && p.autoComment
          ? "批注翻译由原插件处理"
          : "";
    if (this.alerts.dataset.issue !== issue) {
      this.alerts.dataset.issue = issue;
      this.alerts.replaceChildren();
      if (issue)
        this.alerts.append(
          ui.btn(
            issue,
            () => this.menus.settings(),
            "banner",
            ui.icon("warn", 14),
            issue,
            ui.e("span", "grow"),
            "查看",
            ui.icon("next", 12),
          ),
        );
    }
  }
  render(change: Change = {}) {
    if (this.disposed) return;
    const { host, ui } = this;
    const p = host.settings();
    const local = !change.origin || change.origin === host.readerId;
    if (local && change.selection) {
      if (this.history || !change.withinSelection) this.pages.scrollTop = 0;
      this.history = false;
      this.selection = change.selection;
      this.host.hover();
    }
    if (!host.book.paper.lines.length) this.history = false;
    this.selection = this.selection.filter((id) => host.book.line(id));
    this.surface.dataset.theme = p.theme;
    this.surface.dataset.font = p.font;
    this.surface.style.setProperty("--size", p.size + "px");
    this.surface.style.setProperty("--leading", String(p.leading));
    this.controls();
    this.footerContent();
    const lines = this.history
      ? host.book.paper.lines
      : this.selection.map((id) => host.book.line(id)!).filter(Boolean);
    this.pages.setAttribute("aria-label", this.history ? "本篇译文" : "本次选区");
    this.updateCopies();
    if (!lines.length) {
      this.rows.clear();
      this.groups.clear();
      this.pages.replaceChildren(this.empty());
    } else if (change.changed && this.rows.size === lines.length) {
      if (!this.rows.has(change.changed)) return;
      const prev = this.rows.get(change.changed)!;
      const fresh = this.row(host.book.line(change.changed)!);
      if (prev.node !== fresh) prev.node.replaceWith(fresh);
    } else {
      this.pages.querySelector(".empty")?.remove();
      const keep = new Set<string>();
      // Appended ranges can revisit a page. Keep each consecutive run together.
      const groups = new Set<string>();
      let index = "",
        page = -1,
        cursor = 1;
      for (const l of lines) {
        if (l.position.pageIndex !== page) {
          page = l.position.pageIndex;
          index = l.id;
          cursor = 1;
        }
        let group = this.groups.get(index);
        if (!group) {
          group = ui.e(
            "section",
            "chapter",
            ui.e("h2", "page-label", ui.e("span", "", "第 " + l.pageLabel + " 页"), ui.e("i")),
          );
          this.groups.set(index, group);
        }
        if (!groups.has(index)) {
          const target = this.pages.children.item(groups.size);
          if (target !== group) this.pages.insertBefore(group, target);
          groups.add(index);
        }
        keep.add(l.id);
        const old = this.rows.get(l.id)?.node;
        const el = this.row(l);
        if (old && el !== old) old.replaceWith(el);
        const target = group.children.item(cursor);
        if (target !== el) group.insertBefore(el, target);
        cursor++;
      }
      for (const [key, row] of this.rows)
        if (!keep.has(key)) {
          row.node.remove();
          this.rows.delete(key);
        }
      for (const [index, section] of this.groups)
        if (!groups.has(index)) {
          section.remove();
          this.groups.delete(index);
        }
    }
    if (local && change.focus) this.reveal(change.focus, change.withinSelection);
    if (change.note) this.toast(change.note);
  }
}
