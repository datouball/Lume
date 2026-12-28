import { type Link, type NativeNotes, type Passage, Notice } from "../core/model.ts";
import { clean, validPosition, anchor } from "../core/text.ts";
import { updatedComment } from "../core/book.ts";
import type { ZItem } from "./api.d.ts";

export function usable(item: ZItem | undefined): item is ZItem {
  return (
    !!item &&
    !item.deleted &&
    item.isAnnotation() &&
    !item.annotationIsExternal &&
    item.isEditable() &&
    ["highlight", "underline"].includes(item.annotationType) &&
    !!item.annotationText?.trim()
  );
}
export function fromAnnotation(item: ZItem): Passage {
  const position = JSON.parse(item.annotationPosition);
  if (!validPosition(position)) throw new Notice("批注位置不完整。");
  return {
    text: item.annotationText,
    position,
    pageLabel: item.annotationPageLabel || String(position.pageIndex + 1),
    sortIndex: item.annotationSortIndex,
  };
}
export class ZoteroNotes implements NativeNotes {
  item: ZItem;
  constructor(item: ZItem) {
    this.item = item;
  }
  async create(line: Passage, comment: string) {
    if (this.item.deleted || !this.item.isEditable())
      throw new Notice("此文献只读，无法保存高亮。");
    for (const item of this.item.getAnnotations()) {
      if (!usable(item) || clean(item.annotationText) !== clean(line.text)) continue;
      if (anchor(fromAnnotation(item)) === anchor(line)) {
        // Explicit bookmark on a blank, pre-existing highlight can fill it,
        // but a coincidentally identical comment is not proof of ownership.
        if (!item.annotationComment?.trim()) {
          const state = await this.replace(
            { key: item.key, written: "", source: line.text, ids: [] },
            comment,
          );
          if (state === "updated") return item.key;
        }
        throw new Notice("这里已有批注，已保留原内容。");
      }
    }
    const key = Zotero.DataObjectUtilities.generateKey();
    const saved = await Zotero.Annotations.saveFromJSON(
      this.item,
      {
        type: "highlight",
        key,
        color: "#5fb236",
        position: line.position,
        sortIndex: line.sortIndex,
        pageLabel: line.pageLabel,
        text: line.text,
        comment,
        tags: [],
      },
      { notifierData: { lume: true } },
    );
    return saved.key;
  }
  async replace(link: Link, next: string) {
    const item = Zotero.Items.getByLibraryAndKey(this.item.libraryID, link.key);
    if (!item || item.deleted) return "missing" as const;
    if (
      !usable(item) ||
      item.parentID !== this.item.id ||
      clean(item.annotationText) !== clean(link.source)
    )
      return "changed" as const;
    const current = item.annotationComment || "";
    const merged = updatedComment(current, link.written, next);
    if (!merged) return "changed" as const;
    if (merged !== current) {
      item.annotationComment = merged;
      try {
        await item.saveTx({ notifierData: { lume: true } });
      } catch (e) {
        if (item.annotationComment === merged) item.annotationComment = current;
        throw e;
      }
    }
    return "updated" as const;
  }
}
