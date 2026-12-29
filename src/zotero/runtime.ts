import { Book } from "../core/book.ts";
import { LUME_ID, Notice, message, type Preferences, type Passage } from "../core/model.ts";
import { Queue } from "../core/services.ts";
import { clean, anchor } from "../core/text.ts";
import { Panel } from "../ui/panel.ts";
import { UI } from "../ui/kit.ts";
import { englishPopup, TranslationPopup } from "../ui/popup.ts";
import { pairOf } from "../ui/copy.ts";
import type { Reader, ReaderEvent, ReaderHandler, ZItem, Extra } from "./api.d.ts";
import { Cache, readSettings, writeSettings } from "./storage.ts";
import { ZoteroNotes, fromAnnotation, usable } from "./annotations.ts";
import {
  selection,
  selectionBounds,
  selectedPassage,
  passages,
  Preview,
  Dock,
  currentView,
  toolbarButton,
} from "./reader.ts";
import { Translator, flags } from "./translators.ts";
import { paperTitle } from "./title.ts";

interface Mounted {
  panel: Panel;
  reader: Reader;
  book: Book;
  dock: Dock;
  remove: () => void;
}
interface Lease {
  book: Promise<Book>;
  users: number;
}
const uid = () => Zotero.DataObjectUtilities.generateKey();
const keyOf = (item: ZItem) => item.libraryID + "/" + item.key;
const pinKey = "lume.openPapers.v1";
function readPins(): string[] {
  try {
    const raw = JSON.parse(String(Zotero.Prefs.get(pinKey) ?? "[]"));
    return Array.isArray(raw) ? raw.filter((v) => typeof v === "string").slice(-50) : [];
  } catch {
    return [];
  }
}
async function copy(text: string) {
  Components.classes["@mozilla.org/widget/clipboardhelper;1"]
    .getService(Components.interfaces.nsIClipboardHelper)
    .copyString(text);
}

export class Runtime {
  private panels = new Map<string, Mounted>();
  private opening = new Map<string, Promise<Mounted>>();
  private books = new Map<string, Lease>();
  private releasing = new Map<string, Promise<void>>();
  private handlers: [string, ReaderHandler][] = [];
  private observers: string[] = [];
  private notifier?: string;
  private settings = readSettings();
  private store = new Cache();
  private queue = new Queue();
  private translator = new Translator();
  private pins = new Set(readPins());
  private disposed = false;
  private selections = new WeakSet<object>();
  private keys = new Map<
    string,
    {
      windows: Set<Window>;
      handle: (e: KeyboardEvent) => void;
      popup?: TranslationPopup;
      remove: () => void;
    }
  >();
  private last = new WeakMap<Reader, { key: string; time: number; before?: readonly string[] }>();
  private active = (r: Reader) => this.panels.has(r._instanceID);
  private configure = (patch: Partial<Preferences>) => {
    const next = { ...this.settings, ...patch };
    writeSettings(next);
    this.settings = next;
    for (const { panel } of this.panels.values()) panel.render();
  };
  private pin(key: string, enabled: boolean) {
    this.pins.delete(key);
    if (enabled) this.pins.add(key);
    Zotero.Prefs.set(pinKey, JSON.stringify([...this.pins].slice(-50)));
  }
  private listen(type: string, fn: ReaderHandler) {
    const handler = (event: ReaderEvent) => {
      if (this.disposed || event.reader?.type !== "pdf" || !event.reader.itemID) return;
      try {
        fn(event);
      } catch {
        this.problem(event.reader, "微光暂时无法读取选区。");
      }
    };
    Zotero.Reader.registerEventListener(type, handler, LUME_ID);
    this.handlers.push([type, handler]);
  }
  start() {
    this.listen("renderToolbar", ({ reader, doc, append }) => {
      append(toolbarButton(doc, this.active(reader), () => this.toggle(reader)));
      this.restore(reader);
    });
    this.listen("renderTextSelectionPopup", (e) => this.popup(e));
    this.listen("createViewContextMenu", ({ reader, append }) => {
      append({
        label: this.active(reader) ? "收起微光" : "微光 · 双语精读",
        onCommand: () => this.toggle(reader),
      });
      const selected = selectedPassage(reader);
      if (selected) {
        const last = this.last.get(reader);
        const context = this.panels.get(reader._instanceID)?.panel.context;
        const before = last?.key === anchor(selected) ? last.before : context;
        if (!before || before.length)
          append({
            label: "拼接在上次之后",
            onCommand: () =>
              this.run(reader, async (m) => {
                const previous = before ?? m.panel.context;
                if (!previous.some((id) => m.book.line(id))) {
                  m.panel.toast("请先翻译一段，再选择要拼接的文字。");
                  return;
                }
                if (m.panel.menus.open) m.panel.menus.hide();
                await m.book.select(passages(reader, selected), {
                  origin: reader._instanceID,
                  exact: true,
                  appendTo: previous,
                });
              }),
          });
      }
      const word =
        selected?.text ??
        clean(currentView(reader)?._iframeWindow?.getSelection()?.toString() ?? "");
      if (word && word.length <= 120)
        append({
          label: "设置本篇术语",
          onCommand: () => this.run(reader, (m) => m.panel.menus.termForm(word)),
        });
    });
    this.notifier = Zotero.Notifier.registerObserver(
      {
        notify: (event, type, ids, extra) => {
          // Don't block a Zotero transaction waiting for translation or another saveTx.
          if (this.disposed) return;
          if (type === "tab" && event === "close") {
            for (const reader of Zotero.Reader._readers ?? []) {
              if (reader.tabID && ids.includes(reader.tabID))
                this.keys.get(reader._instanceID)?.remove();
            }
            for (const m of this.panels.values())
              if (m.reader.tabID && ids.includes(m.reader.tabID))
                void this.unmount(m.reader, false);
          }
          if (type === "item") this.items(event, ids, extra || {});
        },
      },
      ["item", "tab"],
      "lume",
    );
    for (const key of ["enableAuto", "enableComment"])
      this.observers.push(
        Zotero.Prefs.registerObserver("ZoteroPDFTranslate." + key, () => {
          for (const { panel } of this.panels.values()) panel.render();
        }),
      );
    // Hot installation: currently open tabs have already rendered their toolbar.
    for (const r of Zotero.Reader._readers ?? []) {
      if (r.type !== "pdf" || !r.itemID) continue;
      void Promise.resolve(r._initPromise)
        .then(() => {
          if (this.disposed || r._isUninitialized) return;
          const doc = r._iframeWindow?.document;
          const group = doc?.querySelector(".toolbar .end .custom-sections");
          if (group && !group.querySelector(".lume-toggle")) {
            const wrap = doc.createElement("div");
            wrap.className = "section lume-slot";
            wrap.append(toolbarButton(doc, this.active(r), () => this.toggle(r)));
            group.append(wrap);
          }
          this.restore(r);
        })
        .catch(() => {});
    }
  }

  private items(event: string, ids: (string | number)[], extra: Extra) {
    if (!this.panels.size) return;
    for (const id of ids) {
      const data = extra[id];
      if (event === "delete" && data?.key) {
        for (const m of this.panels.values()) {
          if (m.book.options.key.startsWith(data.libraryID + "/")) m.book.forgetLink(data.key);
        }
      }
      // Reader-originated highlights only. Don't send imported or synced text,
      // edits from the library, or highlights created by Lume to a service.
      if (
        event !== "add" ||
        !data?.instanceID ||
        data.lume ||
        data.skipAutoSync ||
        !this.settings.autoComment ||
        flags().comment
      )
        continue;
      const m = this.panels.get(data.instanceID);
      if (!m) continue;
      const item = Zotero.Items.get(Number(id));
      if (!usable(item) || item.parentID !== m.reader.itemID || item.annotationComment?.trim())
        continue;
      setTimeout(() => {
        if (this.panels.get(data.instanceID!) !== m) return;
        try {
          const passage = fromAnnotation(item);
          void m.book
            .attach(item.key, item.annotationText, passages(m.reader, passage))
            .catch((e) => m.panel.toast(message(e)));
        } catch (e) {
          m.panel.toast(message(e));
        }
      }, 0);
    }
  }
  private popup({ doc, params, append, reader }: ReaderEvent) {
    const a = params.annotation;
    if (!a?.text?.trim() || !a.position) return;
    const p = selection(a);
    const m = this.panels.get(reader._instanceID);
    const automatic = m && this.settings.autoSelect && !flags().auto;
    const u = new UI(doc, (e) => this.problem(reader, message(e)));
    const short =
      p.text.length <= 100 &&
      p.text.split(/\s+/).length <= 9 &&
      !/[?!。！？]|[a-z]{3,}\.$/i.test(p.text);
    const popup: TranslationPopup = new TranslationPopup(u, {
      source: p.text,
      english: englishPopup(
        this.settings.popupLanguage,
        Zotero.locale ?? doc.defaultView?.navigator.language,
      ),
      copy,
      bounds: () => selectionBounds(reader, p),
      translate: () => this.inline(reader, p, popup),
      translatedTerm: (word, source) =>
        this.run(reader, (m) => m.panel.menus.translatedTerm(word, source)),
      term: short ? () => this.run(reader, (m) => m.panel.menus.termForm(p.text)) : undefined,
    });
    append(popup.el);
    this.bindKeys(reader, popup);
    if (this.selections.has(a)) return;
    this.selections.add(a);
    const last = this.last.get(reader),
      key = anchor(p);
    if (last && last.key === key && Date.now() - last.time < 500) return;
    this.last.set(reader, {
      key,
      time: Date.now(),
      before: last?.key === key ? last.before : m?.panel.context,
    });
    if (m) void this.translate(m, p, !!automatic);
  }
  // A popup can translate without mounting, resizing or pinning a dock.
  // A separate lease lets a pending popup share the same cache and queue as
  // the sidebar, including when the sidebar is toggled mid-request.
  private async inline(r: Reader, p: Passage, popup: TranslationPopup) {
    const item = Zotero.Items.get(r.itemID);
    if (!item?.isPDFAttachment()) throw new Notice("无法读取 PDF 附件。");
    const parts = passages(r, p);
    const book = await this.acquire(item);
    try {
      if (this.disposed || r._isUninitialized || !popup.el.isConnected)
        throw new Notice("选区已关闭。");
      const last = this.last.get(r);
      if (last?.key === anchor(p)) last.before ??= book.lastSelection();
      const lines = await book.select(parts, {
        exact: true,
        origin: r._instanceID,
        context: this.panels.get(r._instanceID)?.panel.context,
      });
      const error = lines.map((l) => book.errors.get(l.id)).find(Boolean);
      const { translation } = pairOf(lines);
      if (!translation || lines.some((l) => book.line(l.id) !== l))
        throw new Notice(error || "译文暂不可用，请重试。");
      const warnings = lines.map((l) => l.warning).filter(Boolean);
      if (error) warnings.unshift(error + " 已保留上次译文。");
      return {
        translation,
        warning: warnings.join(" "),
        pairs: lines[0].target === "en" ? undefined : lines.map((l) => pairOf([l])),
      };
    } finally {
      await this.release(book);
    }
  }

  private bindKeys(r: Reader, popup?: TranslationPopup) {
    const id = r._instanceID;
    if (!this.keys.has(id)) {
      const windows = new Set<Window>();
      const content = r._iframeWindow;
      const handle = (e: KeyboardEvent) => {
        const current = this.keys.get(id)?.popup;
        const panel = this.panels.get(id)?.panel;
        if (current?.el.isConnected && (current.expanded || current.source !== panel?.source)) {
          current.handleKey(e);
        } else panel?.handleKey(e);
      };
      const remove = () => {
        this.keys.delete(id);
        for (const w of windows) {
          try {
            w.removeEventListener("keydown", handle, true);
          } catch {
            /* closed view */
          }
        }
        windows.clear();
        try {
          content.removeEventListener("unload", remove);
        } catch {
          /* closed reader */
        }
      };
      this.keys.set(id, { windows, handle, remove });
      content.addEventListener("unload", remove, { once: true });
    }
    const keys = this.keys.get(id)!;
    if (popup) keys.popup = popup;
    for (const win of [
      r._iframeWindow,
      r._internalReader?._primaryView?._iframeWindow,
      r._internalReader?._secondaryView?._iframeWindow,
    ]) {
      if (!win || keys.windows.has(win)) continue;
      keys.windows.add(win);
      win.addEventListener("keydown", keys.handle, true);
    }
  }

  private async translate(m: Mounted, p: Passage, allow = true) {
    try {
      if (m.panel.menus.open && !m.panel.root.activeElement?.matches("input,textarea,select"))
        m.panel.menus.hide();
      await m.book.select(passages(m.reader, p), {
        allow,
        origin: m.reader._instanceID,
        context: m.panel.context,
      });
    } catch (e) {
      m.panel.toast(message(e));
    }
  }
  private restore(r: Reader) {
    if (this.active(r) || this.opening.has(r._instanceID)) return;
    const item = Zotero.Items.get(r.itemID);
    if (item && this.pins.has(keyOf(item))) this.run(r, () => {});
  }
  private problem(r: Reader, info: string) {
    const m = this.panels.get(r._instanceID);
    if (m) m.panel.toast(info);
    else {
      const doc = r._iframe?.ownerDocument;
      const parent = r._iframe?.parentElement;
      if (!parent || !doc) return;
      const el = new UI(doc, () => {}).e("div", "lume-notice", info);
      el.style.cssText =
        "position:absolute;top:52px;right:24px;max-width:315px;background:#28473d;color:white;padding:10px 14px;border-radius:8px;z-index:20;font:14px/1.5 system-ui";
      parent.append(el);
      setTimeout(() => el.remove(), 5000);
    }
  }
  private run(r: Reader, work: (m: Mounted) => unknown) {
    void this.open(r)
      .then(work)
      .catch((e) => {
        if (this.disposed || r._isUninitialized) return;
        this.problem(r, e instanceof Notice ? e.message : "无法打开微光。请重新打开 PDF 后再试。");
        Zotero.debug(
          "[Lume] Reader action failed: " + (e instanceof Error ? e.name : "Unavailable"),
        );
      });
  }
  private toggle(reader: Reader) {
    if (this.active(reader)) {
      void this.unmount(reader, true);
      return;
    }
    this.run(reader, () => {});
  }
  private toolbar(r: Reader) {
    try {
      const btn = r._iframeWindow?.document.querySelector<HTMLElement>(".lume-toggle");
      if (btn) {
        const active = this.active(r);
        btn.setAttribute("aria-pressed", String(active));
        btn.classList.toggle("active", active);
        btn.style.color = active ? "light-dark(#226b59,#94d4bf)" : "";
      }
    } catch {
      /* document is being unloaded */
    }
  }
  private async acquire(item: ZItem) {
    const key = keyOf(item);
    await this.releasing.get(key);
    if (this.disposed) throw new Notice("微光已关闭。");
    let lease = this.books.get(key);
    if (!lease) {
      const book = this.store.load(key).then((paper) => {
        paper.links = paper.links.filter((link) => {
          const note = Zotero.Items.getByLibraryAndKey(item.libraryID, link.key);
          return note && !note.deleted && note.parentID === item.id;
        });
        return new Book({
          paper,
          key,
          uid,
          store: this.store,
          settings: () => this.settings,
          queue: this.queue,
          title: () => paperTitle(item),
          notes: new ZoteroNotes(item),
          provider: (r) => {
            if (this.disposed) throw new Notice("微光已关闭。");
            return this.translator.translate(r);
          },
          allowNotes: () => !flags().comment,
        });
      });
      lease = { book, users: 0 };
      this.books.set(key, lease);
    }
    lease.users++;
    try {
      return await lease.book;
    } catch (e) {
      this.books.delete(key);
      throw e;
    }
  }
  private async release(book: Book) {
    const key = book.options.key;
    const lease = this.books.get(key);
    if (!lease || --lease.users > 0) return;
    this.books.delete(key);
    const closing = book.close().finally(() => this.releasing.delete(key));
    this.releasing.set(key, closing);
    await closing;
  }
  private open(r: Reader): Promise<Mounted> {
    const id = r._instanceID;
    const existing = this.panels.get(id);
    if (existing) return Promise.resolve(existing);
    const pending = this.opening.get(id);
    if (pending) return pending;
    const work = this.mount(r).finally(() => this.opening.delete(id));
    this.opening.set(id, work);
    return work;
  }
  private async mount(r: Reader): Promise<Mounted> {
    const item = Zotero.Items.get(r.itemID);
    if (!item?.isPDFAttachment()) throw new Notice("仅支持 Zotero 文库中可选择文字的 PDF。");
    const book = await this.acquire(item);
    let dock: Dock | undefined;
    try {
      if (this.disposed || r._isUninitialized || !r._iframe?.isConnected)
        throw new Notice("阅读器已关闭。");
      const preview = new Preview(r);
      dock = new Dock(r, this.settings.width, (width) => this.configure({ width }));
      let navigation = 0;
      const jump = async (l: Parameters<Preview["navigate"]>[0]) => {
        const request = ++navigation;
        if (dock?.layoutReady) await dock.layoutReady;
        if (request === navigation && dock?.mount.isConnected) await preview.navigate(l);
      };
      const panel = new Panel(
        dock.mount,
        {
          book,
          readerId: r._instanceID,
          flags,
          uid,
          settings: () => this.settings,
          configure: this.configure,
          copy,
          openProviderSettings: () => {
            const pane = Zotero.PreferencePanes?.pluginPanes.find(
              (p) => p.pluginID === "zoteropdftranslate@euclpts.com",
            );
            Zotero.Utilities.Internal.openPreferences(pane?.id);
          },
          navigate: (l) => {
            void jump(l).catch(() => panel.toast("无法定位到原文。"));
          },
          hover: (l) => preview.show(l),
          close: () => void this.unmount(r, true),
          hasSecret: (p) => this.translator.keys.has(p),
          saveProfile: async (p, secret, clear) => {
            const old = this.settings.profiles.find((v) => v.id === p.id);
            await this.translator.keys.update(p, secret, clear, old);
            this.configure({
              engine: p.id,
              profiles: [...this.settings.profiles.filter((v) => v.id !== p.id), p],
            });
          },
          removeProfile: async (p) => {
            this.translator.keys.remove(p);
            const removingCurrent = this.settings.engine === p.id;
            this.configure({
              profiles: this.settings.profiles.filter((v) => v.id !== p.id),
              ...(removingCurrent ? { engine: "bing", autoSelect: false, autoComment: false } : {}),
            });
          },
          testProfile: (p, s, c) => this.translator.test(p, s, c),
        },
        (width, commit) => dock!.resize(width, commit),
      );
      this.bindKeys(r);
      const unload = () => void this.unmount(r, false);
      const clear = () => panel.clearFocus();
      const content = r._iframeWindow;
      const pdf = currentView(r)?._iframeWindow;
      content.addEventListener("unload", unload, { once: true });
      pdf?.addEventListener("pointerdown", clear, true);
      const remove = () => {
        try {
          content.removeEventListener("unload", unload);
          pdf?.removeEventListener("pointerdown", clear, true);
        } catch {
          /* closed */
        }
      };
      const m = { panel, dock, reader: r, book, remove };
      this.panels.set(r._instanceID, m);
      this.pin(keyOf(item), true);
      this.toolbar(r);
      return m;
    } catch (e) {
      dock?.remove();
      await this.release(book);
      throw e;
    }
  }
  private async unmount(r: Reader, explicit: boolean) {
    const m = this.panels.get(r._instanceID);
    if (!m) return;
    this.panels.delete(r._instanceID);
    this.last.delete(r);
    if (explicit) this.pin(m.book.options.key, false);
    m.remove();
    m.panel.dispose();
    m.dock.remove();
    this.toolbar(r);
    await this.release(m.book);
  }
  async stop() {
    this.disposed = true;
    for (const [name, fn] of this.handlers) Zotero.Reader.unregisterEventListener(name, fn);
    for (const id of this.observers) Zotero.Prefs.unregisterObserver(id);
    if (this.notifier) Zotero.Notifier.unregisterObserver(this.notifier);
    this.translator.stop();
    for (const keys of this.keys.values()) keys.remove();
    await Promise.allSettled(this.opening.values());
    await Promise.all([...this.panels.values()].map((m) => this.unmount(m.reader, false)));
    // A popup-only request may still be awaiting an uncancellable external
    // provider. Invalidate its book now so it cannot reopen storage on return.
    const outstanding = [...this.books.values()];
    this.books.clear();
    await Promise.allSettled(outstanding.map(({ book }) => book.then((b) => b.close())));
    await Promise.allSettled(this.releasing.values());
    for (const r of Zotero.Reader._readers ?? []) {
      try {
        r._iframeWindow?.document
          .querySelectorAll(".lume-slot,.lume-toggle,.lume-popup")
          .forEach((el) => el.remove());
      } catch {
        /* closed */
      }
    }
    await this.store.close();
  }
}
