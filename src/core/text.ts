import type { Passage, Position, Rect } from "./model.ts";
import { Notice } from "./model.ts";

export const clean = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[\u00ad\u200b]/g, "")
    .replace(/\s+/gu, " ")
    .trim();
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const abbrev =
  /\b(?:e\.g|i\.e|cf|vs|figs?|eqs?|refs?|sec|ch|vol|no|approx|dr|mrs?|prof|ms|pp|incl)\.$/iu;
const newSentence =
  /^(?:A|An|The|It|We|I|They|He|She|These|Those|This|That|For|In|As|By|Our|Next|Then|Finally|In contrast|However|Thus|On|To|When|Both|All|Each|At|If|Unlike|With|Without|Results|Figure|Table)\b/u;
function continues(previous: string, part: string) {
  if (abbrev.test(previous) || /^\[\d+(?:[-,]\d+)*\]\.$/.test(part)) return true;
  // Distinguish author initials from variables at a sentence boundary, e.g.
  // “A. Smith” versus “We use model A. The result …”.
  if (newSentence.test(part)) return false;
  if (/\bet al\.$/i.test(previous)) return true;
  if (
    /\b(?:model|option|method|set|group|case|system|policy|variable|trial|appendix|variant|table|figure|section)\s+[A-Z]\.$/i.test(
      previous,
    )
  )
    return false;
  return /(?:^|[\s(])[A-Z]\.$/.test(previous) && /^\p{Lu}/u.test(part);
}
export function sentences(text: string): string[] {
  const parts: string[] = [];
  for (const { segment } of segmenter.segment(clean(text))) {
    const part = segment.trim();
    if (!part) continue;
    const previous = parts.at(-1);
    if (previous && continues(previous, part)) {
      parts[parts.length - 1] += " " + part;
    } else parts.push(part);
  }
  return parts;
}

export function validPosition(p: Position | undefined): p is Position {
  function valid(rects: Rect[]) {
    return (
      Array.isArray(rects) &&
      rects.length > 0 &&
      rects.every((r) => Array.isArray(r) && r.length === 4 && r.every((n) => Number.isFinite(n)))
    );
  }
  return (
    !!p &&
    Number.isSafeInteger(p.pageIndex) &&
    p.pageIndex >= 0 &&
    valid(p.rects) &&
    (!p.nextPageRects || valid(p.nextPageRects))
  );
}
export function anchor(p: Passage) {
  const { pageIndex, rects, nextPageRects } = p.position;
  const key = (r: Rect) => r.map((x) => Math.round(x * 4)).join(",");
  const last = (nextPageRects ?? rects).at(-1)!;
  return [
    pageIndex,
    key(rects[0]),
    Number(!!nextPageRects),
    key(last),
    p.part ?? "",
    clean(p.text),
  ].join("|");
}
export function order(a: Passage, b: Passage): number {
  return (
    a.position.pageIndex - b.position.pageIndex ||
    a.sortIndex.localeCompare(b.sortIndex) ||
    b.position.rects[0][3] - a.position.rects[0][3] ||
    a.position.rects[0][0] - b.position.rects[0][0]
  );
}
function contains(outer: Rect, inner: Rect) {
  const my = (inner[1] + inner[3]) / 2;
  return (
    my >= outer[1] - 0.5 &&
    my <= outer[3] + 0.5 &&
    inner[0] >= outer[0] - 1.5 &&
    inner[2] <= outer[2] + 1.5
  );
}
export function covers(outer: Passage, inner: Passage): boolean {
  if (!clean(outer.text).includes(clean(inner.text))) return false;
  const a = outer.position,
    b = inner.position;
  const first =
    a.pageIndex === b.pageIndex
      ? a.rects
      : a.pageIndex + 1 === b.pageIndex
        ? a.nextPageRects
        : undefined;
  if (!first || !b.rects.every((rect) => first.some((r) => contains(r, rect)))) return false;
  return (
    !b.nextPageRects ||
    (a.pageIndex === b.pageIndex &&
      !!a.nextPageRects &&
      b.nextPageRects.every((rect) => a.nextPageRects!.some((r) => contains(r, rect))))
  );
}

export interface Glyph {
  c: string;
  rect: Rect;
  inlineRect?: Rect;
  lineBreakAfter?: boolean;
  ignorable?: boolean;
}
export interface PageChars {
  chars: Glyph[];
  viewBox?: number[];
  label?: string;
}
export type Pages = Record<number, PageChars | undefined>;

interface Located {
  index: number;
  glyph: Glyph;
  page: number;
  line: number;
}
const fold = (s: string) => s.normalize("NFKC").replace(/[\s\u00ad\u200b]/gu, "");
function within(char: Glyph, rect: Rect) {
  const [l, b, r, t] = char.rect;
  const x = (l + r) / 2,
    y = (b + t) / 2;
  return x >= rect[0] - 0.05 && x <= rect[2] + 0.05 && y >= rect[1] - 0.25 && y <= rect[3] + 0.25;
}

// Read glyphs from this selection only. Character order is the reader's text order,
// not a top-to-bottom sort that would mix columns. Never interpolate widths.
function project(p: Passage, pages: Pages): Located[] {
  const { pageIndex, rects, nextPageRects } = p.position;
  const result: Located[] = [];
  for (const [delta, range] of [rects, nextPageRects].entries()) {
    if (!range?.length) continue;
    const page = pageIndex + delta;
    const chars = pages[page]?.chars;
    if (!chars?.length) return [];
    let line = 0;
    for (let i = 0; i < chars.length; i++) {
      const glyph = chars[i];
      if (!glyph.ignorable && glyph.rect && range.some((r) => within(glyph, r))) {
        const point = { glyph, index: i, page, line };
        for (let j = 0; j < fold(glyph.c).length; j++) result.push(point);
      }
      if (glyph.lineBreakAfter) line++;
    }
  }
  return result;
}
function boxes(glyphs: Located[], pageIndex: number): Rect[] {
  const result: Rect[] = [];
  let lastLine = -1;
  for (const { glyph, line, page } of glyphs) {
    if (page !== pageIndex) continue;
    const rect = glyph.inlineRect ?? glyph.rect;
    if (line !== lastLine) {
      result.push([...rect]);
      lastLine = line;
    } else {
      const prev = result.at(-1)!;
      prev[0] = Math.min(prev[0], rect[0]);
      prev[1] = Math.min(prev[1], rect[1]);
      prev[2] = Math.max(prev[2], rect[2]);
      prev[3] = Math.max(prev[3], rect[3]);
    }
  }
  return result.map((r) => r.map((x) => Math.round(x * 1000) / 1000) as Rect);
}
const padded = (n: number, places: number) =>
  String(Math.max(0, Math.floor(n)))
    .padStart(places, "0")
    .slice(0, places);
export function splitPassage(input: Passage, pages: Pages = {}): Passage[] {
  if (!validPosition(input.position)) throw new Notice("没有读到这段文字的位置，请重新框选正文。");
  if (input.text.length > 12000) throw new Notice("一次最多选 12,000 个字符。请分段选择。");
  const chunks = sentences(input.text);
  if (!chunks.length) throw new Notice("请选择可以复制的文字。");
  if (chunks.length > 40) throw new Notice("一次最多选 40 句。请分段选择。");
  const fallback = () => chunks.map((text, part) => ({ ...input, text, grouped: true, part }));
  if (chunks.length === 1) return [{ ...input, text: chunks[0] }];
  const points = project(input, pages);
  const target = fold(chunks.join(""));
  let actual = "";
  let last: Located | undefined;
  for (const point of points) {
    if (last !== point) actual += fold(point.glyph.c);
    last = point;
  }
  if (actual !== target || !points.length) return fallback();
  const out: Passage[] = [];
  let offset = 0;
  for (const text of chunks) {
    const glyphs = points.slice(offset, offset + fold(text).length);
    offset += glyphs.length;
    if (!glyphs.length) return fallback();
    const { page, index } = glyphs[0];
    const rects = boxes(glyphs, page);
    const nextPageRects = boxes(glyphs, page + 1);
    const top = (pages[page]?.viewBox?.[3] ?? 0) - rects[0][3];
    const label =
      page === input.position.pageIndex ? input.pageLabel : pages[page]?.label || String(page + 1);
    out.push({
      text,
      pageLabel: label,
      position: { pageIndex: page, rects, ...(nextPageRects.length ? { nextPageRects } : {}) },
      sortIndex: [padded(page, 5), padded(index, 6), padded(top, 5)].join("|"),
    });
  }
  return out;
}
