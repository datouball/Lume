import test from "node:test";
import assert from "node:assert/strict";
import { clean, sentences, splitPassage, type Glyph, type Pages } from "../src/core/text.ts";
import type { Passage } from "../src/core/model.ts";
import { term, matched, protect } from "../src/core/terms.ts";

test("academic abbreviations, decimals and citations", () => {
  assert.deepEqual(sentences("See Fig. 2 and Eq. (3). We use 3.14. Next test."), [
    "See Fig. 2 and Eq. (3).",
    "We use 3.14.",
    "Next test.",
  ]);
  assert.deepEqual(sentences("Smith et al. Report two results. Test? Yes!"), [
    "Smith et al. Report two results.",
    "Test?",
    "Yes!",
  ]);
  assert.equal(clean("re\u00adsult\n  1"), "result 1");
});
function glyphs(s: string, y: number): Glyph[] {
  return [...s].map((c, i) => ({
    c,
    rect: [10 + i * 5, y, 15 + i * 5, y + 10],
    lineBreakAfter: i === s.length - 1,
  }));
}
const input: Passage = {
  text: "One. Two.",
  position: { pageIndex: 1, rects: [[10, 18, 55, 28]] },
  pageLabel: "ii",
  sortIndex: "00001|000000|00072",
};
test("two sentences on one line and a reverse sub-selection", () => {
  const pages: Pages = { 1: { chars: glyphs("One. Two.", 18), viewBox: [0, 0, 100, 100] } };
  const [a, b] = splitPassage(input, pages);
  assert.deepEqual(a.position.rects, [[10, 18, 30, 28]]);
  assert.deepEqual(b.position.rects, [[35, 18, 55, 28]]);
  assert.equal(b.sortIndex, "00001|000005|00072");
});
test("page transitions include only the selected glyphs", () => {
  const pages: Pages = {
    1: { chars: glyphs("One.", 18) },
    2: { chars: glyphs("Two.", 60), label: "iii" },
  };
  const parts = splitPassage(
    {
      ...input,
      position: { pageIndex: 1, rects: [[10, 18, 30, 28]], nextPageRects: [[10, 60, 30, 70]] },
    },
    pages,
  );
  assert.deepEqual(
    parts.map((p) => [p.pageLabel, p.position.pageIndex]),
    [
      ["ii", 1],
      ["iii", 2],
    ],
  );
});
test("unreliable glyph geometry falls back to the whole selection", () => {
  assert.ok(splitPassage(input).every((p) => p.grouped));
  assert.throws(() => splitPassage({ ...input, text: "Test. ".repeat(41) }), /40/);
});
test("prefer whole terms, protect TeX and keep case", () => {
  const terms = [
    term("model", "模型", false),
    term("model routing", "模型路由", false),
    term("harness", "", true),
    term("C++", "语言", false),
  ];
  const src = "Model routing in Harness, C++ models, $x_i$ [1, 2].";
  assert.deepEqual(
    matched(src, terms).map((t) => t.target),
    ["模型路由", "harness", "语言"],
  );
  const m = protect(src, terms);
  assert.equal(m.restore(m.masked), "模型路由 in Harness, 语言 models, $x_i$ [1, 2].");
  assert.throws(() => m.restore("missing"), /不完整/);
  assert.throws(() => m.restore(m.masked + " " + m.masked), /改动/);
});

test("author initials and sentence-final model labels stay distinct", () => {
  assert.deepEqual(sentences("A. Smith used model B. The result is clear."), [
    "A. Smith used model B.",
    "The result is clear.",
  ]);
  assert.deepEqual(sentences("We follow Lee et al. This reduces cost."), [
    "We follow Lee et al.",
    "This reduces cost.",
  ]);
  assert.deepEqual(sentences("See Sec. 2.1. We test option A. Errors remain."), [
    "See Sec. 2.1.",
    "We test option A.",
    "Errors remain.",
  ]);
});
test("literal formulas win against overlapping term rules", () => {
  const rule = term("cost", "成本", false);
  const eq = String.raw`$cost(x)$ $$cost(y)$$ \(cost(z)\) \[cost(a)\] [1–3]`;
  assert.deepEqual(matched(eq, [rule]), []);
  const protectedText = protect(eq + " cost", [rule]);
  assert.equal(protectedText.restore(protectedText.masked), eq + " 成本");
});
