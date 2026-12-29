import { Notice, type Term } from "./model.ts";
import { clean } from "./text.ts";
import { mathSpans } from "./math.ts";

export function term(source: string, translation: string, keep: boolean): Term {
  const s = clean(source);
  const t = keep ? s : clean(translation);
  if (!s || !t) throw new Notice("请填写原词和译法。");
  if (s.length > 120 || t.length > 200)
    throw new Notice("原词最长 120 个字符，译法最长 200 个字符。");
  return { source: s, target: t, keep };
}
export function identity(s: string) {
  return clean(s).toLowerCase();
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s: string) => /[\p{Script=Latin}\p{N}_]/u.test(s);

type Hit = { start: number; end: number; target: string; rule?: Term };
function literals(text: string): Hit[] {
  const hits = mathSpans(text).map(({ start, end }) => ({
    start,
    end,
    target: text.slice(start, end),
  }));
  for (const m of text.matchAll(/\[\d+(?:[–,\s-]+\d+)*\]/gu)) {
    const start = m.index,
      end = start + m[0].length;
    if (!hits.some((h) => h.start < end && h.end > start)) hits.push({ start, end, target: m[0] });
  }
  return hits;
}
export function locateTerms(text: string, terms: Term[]): Hit[] {
  const candidates: Hit[] = [];
  if (!terms.length) return candidates;
  const fixed = literals(text);
  for (const rule of terms) {
    if (!rule.source) continue;
    const re = new RegExp(escape(rule.source), "igu");
    for (const match of text.matchAll(re)) {
      const start = match.index!;
      const end = start + match[0].length;
      if (fixed.some((h) => h.start < end && h.end > start)) continue;
      if (word(match[0][0]) && word(text[start - 1] || "")) continue;
      if (word(match[0].at(-1)!) && word(text[end] || "")) continue;
      candidates.push({ start, end, rule, target: rule.keep ? match[0] : rule.target });
    }
  }
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  let end = -1;
  return candidates.filter((h) => {
    if (h.start < end) return false;
    end = h.end;
    return true;
  });
}
export function matched(text: string, terms: Term[]) {
  return [...new Set(locateTerms(text, terms).map((h) => h.rule!))];
}
export function fingerprint(terms: Term[]) {
  return JSON.stringify(terms.map(({ source, target, keep }) => [identity(source), target, keep]));
}
export function protect(source: string, terms: Term[], mode: "all" | "keep" = "all") {
  const termsFound = locateTerms(source, terms);
  const hits =
    mode === "keep" ? termsFound.filter((h) => h.rule?.keep) : [...literals(source), ...termsFound];
  hits.sort((a, b) => a.start - b.start);
  let prefix = "ZXQLM";
  while (source.toUpperCase().includes(prefix)) prefix += "Z";
  let cursor = 0,
    masked = "";
  for (const [i, h] of hits.entries()) {
    masked += source.slice(cursor, h.start) + prefix + i + "MQXZ";
    cursor = h.end;
  }
  masked += source.slice(cursor);
  return {
    masked,
    markers: hits.map((hit, i) => [prefix + i + "MQXZ", hit.target]),
    restore(output: string): string {
      if (!hits.length) return output;
      const seen = new Set<number>();
      const marker = (s: string) => s.split("").join("\\s*");
      const regexp = new RegExp(marker(prefix) + "\\s*(\\d+)\\s*" + marker("MQXZ"), "gi");
      const restored = output.replace(regexp, (_, index: string) => {
        const i = Number(index);
        if (!hits[i] || seen.has(i)) throw new Notice("服务改动了术语标记，请切换引擎或手动编辑。");
        seen.add(i);
        return hits[i].target;
      });
      if (seen.size !== hits.length || !restored.trim())
        throw new Notice("术语或公式标记不完整，请切换引擎或手动编辑。");
      return restored;
    },
  };
}
