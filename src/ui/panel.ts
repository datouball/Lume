import { type Host } from "./host.ts";
import { UI } from "./kit.ts";
import { Menus } from "./menus.ts";
import { type Change } from "../core/book.ts";
import { message, serviceName, type Line } from "../core/model.ts";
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
  private alerts: HTMLElement;
  private toastEl: HTMLElement;
  private hideTimer?: ReturnType<typeof setTimeout>;
  private flashTimer?: ReturnType<typeof setTimeout>;
  private unsubscribe: () => void;
  private rows = new Map<string, Row>();
  private groups = new Map<number, HTMLElement>();
  private active?: string;
  private toolbarKey = "";
  private disposed = false;
  private resize?: (width: number, commit: boolean) => void;
  constructor(parent: HTMLElement, host: Host, resize?: (width: number, commit: boolean) => void) {
    this.resize = resize;
    this.root = parent.shadowRoot || parent.attachShadow({ mode: "open" });
    this.host = host;
    const ui = (this.ui = new UI(parent.ownerDocument, (e) => this.toast(message(e))));
    this.toastEl = ui.e("div", "toast");
    this.toastEl.hidden = true;
    this.toastEl.setAttribute("role", "status");
    this.toolbar = ui.e("header", "bar");
    this.pages = ui.e("main", "pages");
    this.pages.setAttribute("aria-label", "本篇译文");
    this.pages.tabIndex = 0;
    this.alerts = ui.e("div", "alerts");
    this.footer = ui.e("footer", "foot");
    const area = ui.e("div", "area", this.toolbar, this.pages, this.alerts, this.footer);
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
    this.root.replaceChildren(ui.e("style", "", css), this.surface);
    this.pages.addEventListener("click", (e) => {
      if (!(e.target as Element)?.closest(".sentence,button")) this.clearFocus();
    });
    this.surface.addEventListener("keydown", (e) => {
      // Prevent Zotero single-key commands from consuming text input.
      if ((e.target as HTMLElement).matches("input, textarea")) e.stopPropagation();
      if (e.key === "Escape" && !this.menus.open) this.clearFocus();
    });
    this.unsubscribe = host.book.watch((change) => this.render(change));
    this.render({ focus: host.book.paper.lastId });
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
    this.pages
      .querySelectorAll(".current,.flash")
      .forEach((el) => el.classList.remove("current", "flash"));
  }
  private reveal(id: string) {
    this.pages
      .querySelectorAll(".current,.flash")
      .forEach((el) => el.classList.remove("current", "flash"));
    const el = this.rows.get(id)?.node;
    this.active = id;
    if (!el) return;
    el.classList.add("current", "flash");
    const r = el.getBoundingClientRect(),
      bounds = this.pages.getBoundingClientRect();
    if (r.top < bounds.top + 10 || r.bottom > bounds.bottom - 10) {
      this.pages.scrollTop += r.top - bounds.top - Math.max(18, (bounds.height - r.height) * 0.36);
    }
    clearTimeout(this.flashTimer);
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
        ? "在 PDF 中划选文字，点击选区旁的「微光翻译」。"
        : "在左侧 PDF 中划选英文，译文会按原文顺序排在这里。";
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
    body.title = "单击定位原文，双击编辑译文";
    const back = () => {
      this.reveal(l.id);
      book.remember(l.id);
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
      body.append(label);
    } else if (busy || !error) body.append(ui.e("span", "skeleton", ui.e("i"), ui.e("i")));
    else body.append(ui.e("span", "failed-source", l.text));
    node.append(body);
    if (saved) {
      const savedIcon = ui.e("span", "saved", ui.icon("save", 13));
      savedIcon.title = "已保存为批注";
      node.append(savedIcon);
    }
    const details = [];
    if (l.grouped) details.push("定位到整段");
    if (busy && l.translation) details.push("正在重译…");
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
    const copy = ui.iconButton("复制译文", "copy", async () => {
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
    const n = host.book.pending.size,
      flags = host.flags();
    const line = host.book.storageError ? "缓存未保存" : n ? `翻译中 · ${n} 句` : `共 ${count} 句`;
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
    const footerKey = JSON.stringify([line, auto, terms.length, flags.auto, p.autoSelect]);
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
        ui.e("span", "summary", !auto ? "已暂停 · " : "", line),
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
    this.surface.dataset.theme = p.theme;
    this.surface.dataset.font = p.font;
    this.surface.style.setProperty("--size", p.size + "px");
    this.surface.style.setProperty("--leading", String(p.leading));
    this.controls();
    this.footerContent();
    const { lines } = host.book.paper;
    if (!lines.length) {
      this.rows.clear();
      this.groups.clear();
      this.pages.replaceChildren(this.empty());
    } else if (change.changed && this.rows.has(change.changed) && this.rows.size === lines.length) {
      const prev = this.rows.get(change.changed)!;
      const fresh = this.row(host.book.line(change.changed)!);
      if (prev.node !== fresh) prev.node.replaceWith(fresh);
    } else {
      this.pages.querySelector(".empty")?.remove();
      const keep = new Set<string>();
      const groups = new Set<number>();
      const cursors = new Map<number, number>();
      for (const l of lines) {
        const index = l.position.pageIndex;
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
        const cursor = cursors.get(index) ?? 1;
        const target = group.children.item(cursor);
        if (target !== el) group.insertBefore(el, target);
        cursors.set(index, cursor + 1);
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
    if (change.focus) this.reveal(change.focus);
    if (change.note) this.toast(change.note);
  }
}
