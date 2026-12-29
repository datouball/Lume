import { clean } from "../core/text.ts";
import type { ZItem } from "./api.d.ts";

// Read only bibliographic metadata. A standalone attachment often has a
// filename, placeholder or local path as its title. Never send these as context.
function titleOf(item?: ZItem) {
  if (!item || item.deleted) return;
  try {
    const raw = item.getField("title");
    if (typeof raw !== "string") return;
    const value = clean(raw.replace(/<\/?(?:i|b|sup|sub|span)(?:\s+[^>]*)?>/gi, ""));
    if (
      !value ||
      /^(?:pdf|full[ -]?text(?: pdf)?|全文(?: pdf)?|附件|untitled|无标题)$/i.test(value) ||
      /^(?:[a-z]+:\/\/|file:|[/~\\]|[a-z]:[/\\])|\.pdf$/i.test(value)
    )
      return;
    return value;
  } catch {
    return;
  }
}

export function paperTitle(attachment: ZItem): string | undefined {
  if (attachment.parentID) {
    try {
      const parent = Zotero.Items.get(attachment.parentID);
      if (parent?.libraryID === attachment.libraryID) {
        const title = titleOf(parent);
        if (title) return title;
      }
    } catch {
      // A missing parent should not prevent translation.
    }
  }
  const title = titleOf(attachment);
  if (!title) return;
  try {
    const file = attachment.attachmentFilename?.replace(/\.pdf$/i, "");
    return file && clean(file) === title ? undefined : title;
  } catch {
    return;
  }
}
