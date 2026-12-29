import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const dir = "test-results/ui";
await mkdir(dir, { recursive: true });
const browser = await chromium.launch(
  process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : process.platform === "darwin"
      ? { channel: "chrome" }
      : {},
);
const errors = [],
  requests = [];
const page = await browser.newPage({
  locale: "zh-CN",
  viewport: { width: 1440, height: 930 },
  offline: true,
  reducedMotion: "reduce",
});
page.setDefaultTimeout(4500);
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (req) => {
  if (/^https?:/.test(req.url())) requests.push(req.url());
});
const app = pathToFileURL("dist/Lume-Preview.html").href;
const get = (sel) => page.locator(sel);
const button = (name) => page.getByRole("button", { name, exact: true });
const act = async (name) => button(name).click();
const snap = async (name) =>
  page.screenshot({ path: dir + "/" + name + ".png", animations: "disabled" });
const row = (i) => get(".sentence").nth(i);
async function noOverflow() {
  const issues = await page.evaluate(() => {
    const shadow = document.querySelector("#panel").shadowRoot;
    return Array.from(
      shadow.querySelectorAll(".reader,.pages,.body,.bar,.foot,.sheet,.menu,.form,.lume-copy"),
    )
      .filter((el) => el.offsetWidth > 0 && el.scrollWidth - el.clientWidth > 2)
      .map((el) => [el.className, el.scrollWidth, el.clientWidth]);
  });
  assert.deepEqual(issues, []);
}
const examples = JSON.parse(await readFile("demo/reading.json", "utf8"));
await page.addInitScript(() => {
  window.copies = [];
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text) => {
        window.copies.push(text);
      },
    },
  });
});
const checkCopy = async (scope, source, translation) => {
  const mac = await page.evaluate(() => /Mac/i.test(navigator.platform));
  const rows = scope.locator(".lume-copy-action");
  assert.equal(await rows.count(), 3);
  for (let i = 0; i < 3; i++) await rows.nth(i).click();
  for (const digit of ["1", "2", "3"]) {
    await page.keyboard.press((mac ? "Meta+Alt+" : "Control+Shift+") + "Digit" + digit);
  }
  const expected = [source, translation, source + "\n\n" + translation];
  assert.deepEqual(await page.evaluate(() => window.copies.splice(0)), [...expected, ...expected]);
};
try {
  await page.goto(app);
  await get(".translated").nth(6).waitFor();
  assert.equal(await get(".translated").count(), 7);
  await checkCopy(
    get("#panel"),
    examples
      .slice(0, 7)
      .map(([s]) => s)
      .join(" "),
    examples
      .slice(0, 7)
      .map(([, t]) => t)
      .join("\n"),
  );
  await noOverflow();
  await snap("start");
  const phraseRect = await row(1)
    .locator(".translated")
    .evaluate((el) => {
      const node = el.firstChild;
      const start = node.textContent.indexOf("路由器");
      const r = document.createRange();
      r.setStart(node, start);
      r.setEnd(node, start + 3);
      const b = r.getBoundingClientRect();
      return [b.x + 1, b.y + b.height / 2, b.right - 1];
    });
  await page.mouse.move(phraseRect[0], phraseRect[1]);
  await page.mouse.down();
  await page.mouse.move(phraseRect[2], phraseRect[1], { steps: 8 });
  await page.mouse.up();
  await page.mouse.click(phraseRect[0] + 6, phraseRect[1], { button: "right" });
  await page.getByRole("menuitem", { name: "设为术语" }).click();
  await get(".term-source span")
    .filter({ hasText: /^router$/ })
    .click();
  assert.equal(await page.getByLabel("英文原词", { exact: true }).inputValue(), "router");
  await act("保存术语");
  await act("本篇术语");
  assert.match(await button("router").innerText(), /保留英文/);
  await button("router").click();
  await act("删除术语");
  await act("删除");
  await act("关闭窗口");
  await page.mouse.move(0, 0);
  await page.reload();
  await get(".translated").nth(6).waitFor();
  assert.equal(await get(".tools").count(), 0);
  await row(2).locator(".body").focus();
  await page.keyboard.press("Tab");
  assert.equal(
    await row(2)
      .getByLabel("保存高亮和译文")
      .evaluate((el) => el.matches(":focus")),
    true,
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await get('[aria-label="修订译文"]').waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await get("textarea").count(), 0);
  await get('[data-en="4"]').click();
  assert.equal(await get(".current").count(), 1);
  assert.deepEqual(
    await get(".translated").allTextContents(),
    examples.slice(0, 7).map(([, t]) => t),
  );
  assert.equal(await get(".current.flash .translated").innerText(), examples[4][1]);
  await checkCopy(get("#panel"), ...examples[4]);
  await get('[data-en="2"]').click();
  assert.equal(await get(".current.flash .translated").innerText(), examples[2][1]);
  assert.equal(await get(".translated").count(), 7);
  await page.reload();
  assert.equal(await get(".current .translated").innerText(), examples[2][1]);
  assert.equal(await get(".translated").count(), 7);
  await act("查看本篇译文");
  assert.equal(await get(".translated").count(), 7);
  await row(0).locator(".body").hover();
  assert.equal(await get("[data-en='0'].lit").count(), 1);
  await row(0).getByLabel("保存高亮和译文").click();
  await get('[data-en="0"].saved').waitFor();
  assert.equal(await row(0).locator(".saved").count(), 1);
  await row(1).locator(".body").dblclick();
  await get('[aria-label="修订译文"]').fill("我的修订 <script>不会执行</script>");
  await act("保存修改");
  assert.match(await row(1).innerText(), /我的修订/);
  await row(1).locator(".body").hover();
  await row(1).getByLabel("重新翻译").click();
  await act("取消");
  assert.match(await row(1).innerText(), /我的修订/);
  await act("阅读样式");
  await act("夜读");
  await act("楷体");
  await act("增大字号");
  await act("宽松");
  await noOverflow();
  await snap("appearance");
  await page.keyboard.press("Escape");
  assert.equal(await get(".reader").getAttribute("data-theme"), "night");
  assert.equal(await get(".reader").getAttribute("data-font"), "kai");
  await act("本篇术语");
  await button("inference cost").click();
  await page.getByLabel("指定译法", { exact: true }).fill("推理开销");
  await page.getByText("更新本篇已有译文", { exact: true }).click();
  await act("保存术语");
  await page.getByText(/过于频繁.*推理开销/).waitFor();
  await act("下一页");
  await get('[data-en="12"]').click();
  await get('[data-en="9"]').click();
  await get('[data-en="16"]').click();
  assert.equal(await get(".translated").count(), 1);
  await act("查看本篇译文");
  assert.equal(
    await row(7).locator(".translated").innerText(),
    await row(9).locator(".translated").innerText(),
  );
  await row(9).locator(".body").click();
  assert.equal(await get('[data-en="16"].aim').count(), 1);
  await page.reload();
  assert.equal(await get(".translated").count(), 1);
  assert.equal(await get(".translated").innerText(), examples[16][1]);
  await act("查看本篇译文");
  assert.equal(await get(".translated").count(), 10);
  assert.equal(await get(".reader").getAttribute("data-theme"), "night");
  assert.match(await row(1).innerText(), /我的修订/);
  await act("收起微光");
  assert.equal(await get("aside").isVisible(), false);
  await get("#toggle").click();
  await act("阅读样式");
  await act("恢复默认排版");
  await act("关闭窗口");
  const grip = await get(".separator").boundingBox();
  const before = await get("#panel").boundingBox();
  await page.mouse.move(grip.x + 2, grip.y + 80);
  await page.mouse.down();
  await page.mouse.move(grip.x - 74, grip.y + 80, { steps: 8 });
  await page.mouse.up();
  assert.ok((await get("#panel").boundingBox()).width > before.width + 50);
  await page.reload();
  assert.ok((await get("#panel").boundingBox()).width > before.width + 50);
  await get(".separator").dblclick();
  assert.ok(Math.abs((await get("#panel").boundingBox()).width - before.width) < 2);
  await act("更多");
  await act("清除本篇译文");
  await act("清除译文");
  await get(".empty").waitFor();
  assert.equal(await get(".translated").count(), 0);
  await act("重置示例");
  await act("重置");
  await get(".translated").nth(6).waitFor();
  const text = await get('[data-en="1"]').evaluate((el) => {
    const range = document.createRange();
    const first = el.firstChild,
      i = first.textContent.indexOf("router");
    range.setStart(first, i);
    range.setEnd(first, i + 6);
    const rect = range.getBoundingClientRect();
    return [rect.x + 1, rect.y + rect.height / 2, rect.right - 1];
  });
  await page.mouse.move(text[0], text[1]);
  await page.mouse.down();
  await page.mouse.move(text[2], text[1], { steps: 7 });
  await page.mouse.up();
  await act("翻译");
  assert.equal(await get("#quick textarea").inputValue(), examples[1][1]);
  await checkCopy(get("#quick"), ...examples[1]);
  await snap("popup");
  await act("设为术语");
  assert.equal(await page.getByLabel("原词", { exact: true }).inputValue(), "router");
  await page.getByLabel("指定译法", { exact: true }).fill("模型路由器");
  await act("保存术语");
  assert.equal(await get(".terms .number").textContent(), "3");
  await act("本篇术语");
  await snap("glossary");
  await button("router").click();
  await act("删除术语");
  await act("删除");
  await act("关闭窗口");
  assert.equal(await get(".terms .number").textContent(), "2");
  await act("更多");
  await act("阅读设置");
  await page.getByLabel("选区弹窗语言", { exact: true }).selectOption("en");
  await act("关闭窗口");
  await page.mouse.move(text[0], text[1]);
  await page.mouse.down();
  await page.mouse.move(text[2], text[1], { steps: 7 });
  await page.mouse.up();
  await act("Translate");
  assert.equal(await get("#quick textarea").inputValue(), examples[1][1]);
  await get("#quick [aria-label='Copy both']").click();
  assert.deepEqual(await page.evaluate(() => window.copies.splice(0)), [examples[1].join("\n\n")]);
  await act("查看本篇译文");
  for (const [width, height] of [
    [1024, 700],
    [820, 638],
    [430, 830],
    [360, 700],
  ]) {
    await page.setViewportSize({ width, height });
    await noOverflow();
    await snap(String(width));
    await act("阅读样式");
    await act("增大字号");
    await act("增大字号");
    await noOverflow();
    await page.keyboard.press("Escape");
    await noOverflow();
    await act("更多");
    await act("阅读设置");
    await noOverflow();
    await act("关闭窗口");
  }
  await page.setViewportSize({ width: 1180, height: 690 });
  await page.evaluate(() => document.documentElement.style.setProperty("--dock", "245px"));
  await act("阅读样式");
  while (await button("增大字号").isEnabled()) await act("增大字号");
  await noOverflow();
  await act("关闭窗口");
  await noOverflow();
  await act("本篇术语");
  await noOverflow();
  await act("关闭窗口");
  await row(0).locator(".body").dblclick();
  await noOverflow();
  await act("取消");
  await row(1).locator(".body").hover();
  const toolbars = await get(".tools").evaluateAll(
    (items) => items.filter((n) => getComputedStyle(n).opacity === "1").length,
  );
  assert.equal(toolbars, 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log(
    "Offline reader OK · current selection, history, bilingual popups, copy buttons and shortcuts, navigation, notes, revisions, terms, appearance, resize, reset and 5 layouts",
  );
} finally {
  if (errors.length) console.error(errors);
  await snap("last").catch(() => {});
  await browser.close();
}
