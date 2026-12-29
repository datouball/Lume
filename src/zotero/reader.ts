import { type Line, type Passage, type Position, Notice } from "../core/model.ts";
import { clean, splitPassage, validPosition } from "../core/text.ts";
import { ns, UI } from "../ui/kit.ts";
import type { PopupData, Reader, ReaderView } from "./api.d.ts";

// Zotero's public event contains a snapshot of the selected annotation.
// Copy the coordinates immediately: a content-window wrapper dies on tab close.
export function selection(data: PopupData): Passage {
  const position = JSON.parse(JSON.stringify(data.position)) as Position;
  if (!validPosition(position)) throw new Notice("无法获取选区坐标。");
  if (!/^\d{5}\|\d{6}\|\d{5}$/.test(data.sortIndex))
    throw new Notice("缺少 PDF 阅读顺序，请重新选句。");
  return {
    text: clean(data.text),
    pageLabel: data.pageLabel || String(position.pageIndex + 1),
    sortIndex: data.sortIndex,
    position,
  };
}
export function currentView(r: Reader) {
  return r._internalReader?._lastView ?? r._internalReader?._primaryView;
}
// The PDF viewer maintains its own selection, independent of window.getSelection().
export function selectedPassage(r: Reader): Passage | undefined {
  const view = currentView(r);
  const ranges = view?._selectionRanges;
  if (!ranges?.length || ranges.length > 2 || ranges[0].collapsed) return;
  const [first, next] = Array.from(ranges).sort(
    (a, b) => a.position.pageIndex - b.position.pageIndex,
  );
  if (!first.text?.trim() || !first.position || !first.sortIndex) return;
  const p = selection(first);
  p.pageLabel = view?._pdfPages[p.position.pageIndex]?.label || p.pageLabel;
  if (next) {
    if (next.position.pageIndex !== p.position.pageIndex + 1) return;
    p.position.nextPageRects = selection(next).position.rects;
    p.text = clean(first.text + " " + next.text);
  }
  return p;
}
export function passages(r: Reader, p: Passage) {
  const view = currentView(r);
  return splitPassage(p, view?._pdfPages);
}

export function selectionBounds(r: Reader, p: Passage) {
  try {
    const view = currentView(r);
    if (!view?._iframe || !view.getClientRectForPopup) return;
    const position = Components.utils.cloneInto(p.position, r._iframeWindow);
    const [, y1, , y2] = view.getClientRectForPopup(position);
    const offset = view._iframe.getBoundingClientRect().top;
    if (Number.isFinite(y1) && Number.isFinite(y2))
      return { top: y1 + offset, bottom: y2 + offset };
  } catch {
    // The PDF may be unloading. The native popup still supplies its anchor.
  }
}

export class Preview {
  reader: Reader;
  private shown?: { view: ReaderView; position: Position };
  constructor(reader: Reader) {
    this.reader = reader;
  }
  show(l?: Line) {
    try {
      const last = this.shown;
      this.shown = undefined;
      if (last && last.view._highlightedPosition === last.position) {
        last.view._highlightedPosition = null;
        last.view._render?.();
      }
      const view = currentView(this.reader);
      if (!l || !view?._render || !("_highlightedPosition" in view)) return;
      if (view._highlightedPosition) return;
      // Only the transient overlay is used. Do not change the real text selection
      // or create an annotation for a hover.
      const position = Components.utils.cloneInto(l.position, this.reader._iframeWindow);
      view._highlightedPosition = position;
      this.shown = { view, position: view._highlightedPosition };
      view._render();
    } catch {
      this.shown = undefined;
    } // Click navigation still works when internals change.
  }
  async navigate(l: Line) {
    this.show();
    try {
      await this.reader.navigate({ position: l.position });
    } catch {
      await this.reader.navigate({ pageIndex: l.position.pageIndex });
    }
  }
}

export function toolbarButton(doc: Document, active: boolean, toggle: () => void) {
  const u = new UI(doc, () => {});
  const node = u.btn("微光 · 双语精读", toggle, "toolbar-button lume-toggle", u.icon("mark", 19));
  node.setAttribute("aria-pressed", String(active));
  node.style.cssText =
    "width:28px;min-width:24px;height:28px;padding:3px;display:flex;align-items:center;justify-content:center;border-radius:6px;cursor:pointer";
  node.classList.toggle("active", active);
  if (active) node.style.color = "light-dark(#226b59,#94d4bf)";
  return node;
}

// A sibling of the PDF browser keeps credentials and controls in Zotero chrome.
// Never move/reparent the browser: moving it reloads the document and its selection.
export class Dock {
  mount: HTMLElement;
  private parent: HTMLElement;
  private frame: HTMLElement;
  private restore: (() => void)[] = [];
  private baseWidth: number;
  private observer: ResizeObserver;
  private onWidth: (w: number) => void;
  private lastPDFWidth = -1;
  private frameRequest?: number;
  private settled?: Promise<void>;
  private finish?: () => void;
  constructor(reader: Reader, width: number, onWidth: (w: number) => void) {
    const frame = (this.frame = reader._iframe);
    const parent = (this.parent = frame.parentElement!);
    const doc = frame.ownerDocument;
    this.onWidth = onWidth;
    this.baseWidth = width;
    const win = doc.defaultView!;
    this.mount = doc.createElementNS(ns, "div") as HTMLElement;
    this.mount.setAttribute("data-lume-reader", reader._instanceID);
    this.mount.style.cssText =
      "position:absolute;inset:0 0 0 auto;height:100%;min-height:0;min-width:0;display:block;z-index:2;border-left:1px solid rgba(115,130,120,.22);box-sizing:border-box;overflow:hidden";
    this.preserve(parent, "position");
    for (const attr of ["margin-right", "width", "min-width"]) this.preserve(frame, attr);
    if (win.getComputedStyle(parent).position === "static") parent.style.position = "relative";
    parent.appendChild(this.mount);
    this.apply(width);
    this.observer = new win.ResizeObserver(() => this.apply(this.baseWidth));
    this.observer.observe(parent);
  }
  private preserve(el: HTMLElement, attr: string) {
    const original = el.style.getPropertyValue(attr),
      priority = el.style.getPropertyPriority(attr);
    this.restore.push(() => {
      if (original) el.style.setProperty(attr, original, priority);
      else el.style.removeProperty(attr);
    });
  }
  private apply(width: number) {
    const total = this.parent.clientWidth;
    const preferred = width === 0 ? Math.max(360, Math.min(565, total * 0.36)) : width;
    const w = Math.max(
      240,
      Math.min(
        Math.round(preferred),
        820,
        Math.max(260, total - 380),
        Math.floor(total * 0.57) || preferred,
      ),
    );
    if (total - w !== this.lastPDFWidth) {
      this.lastPDFWidth = total - w;
      this.waitForResize();
    }
    this.frame.style.setProperty("margin-right", w + "px", "important");
    this.frame.style.setProperty("width", `calc(100% - ${w}px)`, "important");
    this.frame.style.setProperty("min-width", "0", "important");
    this.mount.style.width = w + "px";
    return w;
  }
  // A width change causes an asynchronous fit-to-width in the nested PDF.js
  // viewer. Jumping in the same layout pass is undone by its scroll restore.
  // Keep one short, shared barrier for the resize and the following paints.
  private waitForResize() {
    const win = this.frame.ownerDocument.defaultView!;
    this.settled ??= new Promise<void>((resolve) => {
      this.finish = resolve;
    });
    if (this.frameRequest !== undefined) win.cancelAnimationFrame(this.frameRequest);
    let paints = 3;
    const paint = () => {
      if (--paints) {
        this.frameRequest = win.requestAnimationFrame(paint);
        return;
      }
      this.finish?.();
      this.settled = undefined;
      this.finish = undefined;
      this.frameRequest = undefined;
    };
    this.frameRequest = win.requestAnimationFrame(paint);
  }
  get layoutReady() {
    return this.settled;
  }
  resize(width: number, commit: boolean) {
    const w = this.apply(width);
    if (commit) {
      this.baseWidth = width === 0 ? 0 : w;
      this.onWidth(this.baseWidth);
    }
  }
  remove() {
    if (this.frameRequest !== undefined)
      this.frame.ownerDocument.defaultView?.cancelAnimationFrame(this.frameRequest);
    this.finish?.();
    this.finish = undefined;
    this.settled = undefined;
    this.observer.disconnect();
    this.mount.remove();
    for (const restore of this.restore) restore();
  }
}
