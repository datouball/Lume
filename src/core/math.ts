// Only rewrite paired math delimiters in generated translations. In particular,
// an unpaired currency symbol, escaped dollar or code example is not an equation.
const formulas =
  /(`+)[^`]*?\1|(?<!\\)\$\$((?:\\[\s\S]|[^\\$])+?)\$\$|(?<![\\$])\$(?![$\s])((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?![\d$])|(?<!\\)\\\(([\s\S]*?)\\\)|(?<!\\)\\\[([\s\S]*?)\\\]/gu;

export function mathSpans(text: string) {
  const spans = [];
  for (const m of text.matchAll(formulas)) {
    if (m[1]) continue;
    const value = (m[2] ?? m[3] ?? m[4] ?? m[5]).trim();
    if (!value) continue;
    spans.push({ start: m.index, end: m.index + m[0].length, value });
  }
  return spans;
}

export function singleDollarMath(text: string) {
  let out = "",
    cursor = 0;
  for (const { start, end, value } of mathSpans(text)) {
    out += text.slice(cursor, start) + "$" + value + "$";
    cursor = end;
  }
  return out + text.slice(cursor);
}
