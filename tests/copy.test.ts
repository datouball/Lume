import test from "node:test";
import assert from "node:assert/strict";
import { copyText, keyMode, pairOf } from "../src/ui/copy.ts";
import { singleDollarMath } from "../src/core/math.ts";
import type { Line } from "../src/core/model.ts";

test("one dollar on each side, no edits to literals, citations, currency, escaped or incomplete text", () => {
  const raw = String.raw`Keep $5 and $x$. \[y\] and $$\frac{1}{2}$$, \(a + b\), [1, 2], \$9, $$unfinished`;
  const result = String.raw`Keep $5 and $x$. $y$ and $\frac{1}{2}$, $a + b$, [1, 2], \$9, $$unfinished`;
  assert.equal(singleDollarMath(raw), result);
  assert.equal(singleDollarMath(result), result);
  assert.equal(singleDollarMath("`$$code$$` vs $$x\ny$$"), "`$$code$$` vs $x\ny$");
  assert.equal(
    singleDollarMath(String.raw`\[\sum_{i=1}^n x_i + \$5\]`),
    String.raw`$\sum_{i=1}^n x_i + \$5$`,
  );
});

test("copy a complete selection in order, no partial target or mixed source while loading", () => {
  const lines = [
    { text: "First.", translation: "第一句。" },
    { text: "Then.", translation: "" },
  ] as Line[];
  const loading = pairOf(lines);
  assert.equal(copyText(loading, "source"), "First. Then.");
  assert.equal(copyText(loading, "translation"), "");
  assert.equal(copyText(loading, "both"), "");
  lines[1].translation = "再来一句。";
  const complete = pairOf(lines);
  assert.equal(copyText(complete, "translation"), "第一句。\n再来一句。");
  assert.equal(copyText(complete, "both"), "First. Then.\n\n第一句。\n再来一句。");
  assert.equal(
    pairOf([
      { text: "上。", target: "en" },
      { text: "下。", target: "en" },
    ] as Line[]).source,
    "上。下。",
  );
});

test("copy shortcuts avoid text editing, Zotero annotations, plain copy, repeats and IME", () => {
  const event = (props = {}) =>
    ({
      code: "Digit1",
      key: "1",
      metaKey: true,
      altKey: true,
      composedPath: () => [],
      ...props,
    }) as unknown as KeyboardEvent;
  assert.equal(keyMode(event(), true), "source");
  assert.equal(keyMode(event({ code: "Digit2", key: "™" }), true), "translation");
  assert.equal(keyMode(event({ code: "Digit3", key: "£" }), true), "both");
  assert.equal(
    keyMode(event({ metaKey: false, altKey: false, ctrlKey: true, shiftKey: true }), false),
    "source",
  );
  for (const patch of [
    { metaKey: false, ctrlKey: true },
    { altKey: false, code: "KeyC", key: "c" },
    { isComposing: true },
    { repeat: true },
    { defaultPrevented: true },
    { composedPath: () => [{ isContentEditable: true }] },
    { composedPath: () => [{ closest: () => true }] },
  ]) {
    assert.equal(keyMode(event(patch), true), undefined);
    assert.equal(keyMode(event(patch), false), undefined);
  }
});
