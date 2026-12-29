// Only packed into the isolated test extension. No test hooks are shipped in Lume.
function install() {}
function shutdown() {}
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
function startup() {
  setTimeout(() => runQA(), 200);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, name, timeout = 8000) {
  const end = Date.now() + timeout;
  do {
    const result = fn();
    if (result) return result;
    await sleep(35);
  } while (Date.now() < end);
  throw new Error("Timeout: " + name);
}
function must(test, detail) {
  if (!test) throw new Error(detail);
}
function box(e) {
  const r = e.getBoundingClientRect();
  return [r.left, r.top, r.width, r.height].map(Math.round);
}
const report = { success: false, screenshots: [], checks: [] };
const checkpoint = (name) => report.checks.push(name);
async function snap(win, name, top = 0) {
  await sleep(180);
  const file = name + ".png";
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = win.innerWidth;
  canvas.height = win.innerHeight - top;
  const ctx = canvas.getContext("2d");
  try {
    const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(
      null,
      1,
      "#ffffff",
      true,
    );
    ctx.drawImage(bitmap, 0, -top);
    bitmap.close();
  } catch (e) {
    ctx.drawWindow(win, 0, top, win.innerWidth, win.innerHeight - top, "#fff");
  }
  const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), (c) =>
    c.charCodeAt(0),
  );
  await IOUtils.write(PathUtils.join(config.root, file), bytes);
  report.screenshots.push(file);
}

function glyphRange(view, text, pageIndex = 0, reverse = false) {
  const chars = view._pdfPages[pageIndex].chars;
  const normalized = (s) => s.replace(/\s/g, "");
  const real = chars.filter((c) => !c.ignorable && c.c.trim());
  const all = real.map((c) => c.c).join("");
  const str = normalized(text);
  const index = reverse ? all.lastIndexOf(str) : all.indexOf(str);
  must(index >= 0, "fixture text not found: " + text);
  return real.slice(index, index + str.length);
}
async function drag(view, text, pageIndex = 0, reverse = false) {
  await until(() => !view._scrolling, "reader scroll settled");
  const glyphs = glyphRange(view, text, pageIndex, reverse);
  const w = view._iframeWindow;
  const point = (g, fraction) => {
    const rect = Array.from(g.rect);
    const pos = Components.utils.cloneInto({ pageIndex, rects: [rect] }, w);
    const [l, t, r, b] = view.getClientRectForPopup(pos);
    return [l + (r - l) * fraction, (t + b) / 2];
  };
  const event = (name, g, fraction) => {
    const [x, y] = point(g, fraction);
    const target = w.document.elementFromPoint(x, y);
    must(!!target, "glyph off screen at " + x + " / " + y);
    const chrome = Zotero.getMainWindow();
    const top = chrome.document.querySelector("browser.reader").getBoundingClientRect();
    const frame = view._iframe.getBoundingClientRect();
    const utils = chrome.windowUtils;
    utils.sendMouseEvent(name, top.x + frame.x + x, top.y + frame.y + y, 0, 1, 0);
  };
  event("mousemove", glyphs[0], 0.14);
  event("mousedown", glyphs[0], 0.14);
  await sleep(65);
  event("mousemove", glyphs.at(-1), 0.9);
  await sleep(95);
  event("mouseup", glyphs.at(-1), 0.9);
  await sleep(145);
  const selected = view._selectionRanges?.map((r) => r.text).join(" ") || "";
  report.lastSelected = selected;
  if (selected.replace(/\s/g, "") !== text.replace(/\s/g, "")) {
    report.expected = text;
    await snap(Zotero.getMainWindow(), "drag-mismatch");
  }
  must(
    selected.replace(/\s/g, "") === text.replace(/\s/g, ""),
    "native drag mismatch: " + selected,
  );
}

function verifyCopies(target, buttons, source, translation) {
  // Only the runner's isolated headless widget clipboard may receive fixtures.
  must(
    Components.classes["@mozilla.org/gfx/info;1"].getService(Components.interfaces.nsIGfxInfo)
      .isHeadless,
    "refusing clipboard checks outside a headless instance",
  );
  const doc = target.ownerDocument;
  const mac = /Mac/.test(doc.defaultView.navigator.platform);
  const expected = [source, translation, source + "\n\n" + translation];
  const clipboard = () => Zotero.Utilities.Internal.getClipboard("text/plain");
  for (let i = 0; i < 3; i++) {
    const digit = String(i + 1);
    const evt = new doc.defaultView.KeyboardEvent(
      "keydown",
      Components.utils.cloneInto(
        {
          key: digit,
          code: "Digit" + digit,
          bubbles: true,
          cancelable: true,
          composed: true,
          metaKey: mac,
          altKey: mac,
          ctrlKey: !mac,
          shiftKey: !mac,
        },
        doc.defaultView,
      ),
    );
    must(evt.code === "Digit" + digit, "key construction failed");
    // A PDF frame and toolbar live in content windows. The sidebar lives
    // in the chrome window's shadow root and accepts direct DOM dispatch.
    let handled;
    if (target.getRootNode().host) handled = !target.dispatchEvent(evt);
    else {
      // Gecko dispatches a trusted copy. Inspect that event in the PDF
      // window rather than reading the unchanged object used to create it.
      const observe = (e) => {
        handled = e.defaultPrevented && e.code === evt.code;
      };
      doc.defaultView.addEventListener("keydown", observe, true);
      try {
        Components.utils
          .unwaiveXrays(doc.defaultView)
          .windowUtils.dispatchDOMEventViaPresShellForTesting(target, evt);
      } finally {
        doc.defaultView.removeEventListener("keydown", observe, true);
      }
    }
    must(handled, "shortcut not handled: " + digit);
    must(clipboard() === expected[i], "clipboard key mismatch " + digit);
  }
  for (let i = 0; i < 3; i++) {
    buttons[i].click();
    must(clipboard() === expected[i], "clipboard button mismatch " + (i + 1));
  }
}

async function runQA() {
  await Zotero.uiReadyPromise;
  if (Zotero.Profile.dir !== config.profile || Zotero.DataDirectory.dir !== config.data) {
    throw new Error("Isolation check failed before fixture creation");
  }
  try {
    report.version = Zotero.version;
    const win = Zotero.getMainWindow();
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    win.resizeTo(1480, 940);
    const calls = [];
    if (config.bridge) {
      await until(
        () => typeof Zotero.PDFTranslate?.api?.translate === "function",
        "Translate for Zotero",
      );
      report.bridgeVersion = Zotero.PDFTranslate.api.getVersion();
      const request = Zotero.HTTP.request.bind(Zotero.HTTP);
      // This optional test loads the installed bridge XPI unchanged. Only its HTTP
      // transport is stubbed, in an empty profile, with no user preferences or keys.
      Zotero.HTTP.request = async (method, url, opts) => {
        const text = (raw) =>
          config.phrases.find((row) => row[0] === raw)?.[1] || "示例译文 " + raw;
        const path = String(url);
        if (/^https:\/\/translate\.(google\.com|googleapis\.com)\/translate_a\/single/.test(path)) {
          const parsed = new URL(path);
          const raw = parsed.searchParams.get("q");
          const service = parsed.hostname === "translate.google.com" ? "google" : "googleapi";
          calls.push({ raw, service });
          return { status: 200, response: [[[text(raw)]]] };
        }
        if (path.startsWith("https://edge.microsoft.com/translate/translatetext")) {
          const raw = JSON.parse(opts.body)[0];
          calls.push({ raw, service: "bing" });
          return { status: 200, response: [{ translations: [{ text: text(raw) }] }] };
        }
        if (path === "https://dict.cnki.net/fyzs-front-api/getToken")
          return { status: 200, response: { code: 200, data: "fixture" } };
        if (path === "https://dict.cnki.net/fyzs-front-api/translate/literaltranslation") {
          calls.push({ service: "cnki" });
          return { status: 200, response: { data: { mResult: config.phrases[1][1] } } };
        }
        return request(method, url, opts);
      };
    } else
      Zotero.PDFTranslate = {
        api: {
          async translate(raw, options) {
            calls.push({ raw, service: options.service });
            const row = config.phrases.find(([a]) => a === raw);
            return { status: "success", result: row?.[1] || "示例译文 " + raw };
          },
        },
      };
    report.calls = calls;
    const marker = PathUtils.join(config.root, "reopen.json");
    if (await IOUtils.exists(marker)) {
      const state = await IOUtils.readJSON(marker);
      const item = Zotero.Items.get(state.id);
      const r = await Zotero.Reader.open(item.id);
      await r._initPromise;
      const dock = await until(
        () => win.document.querySelector("[data-lume-reader]")?.shadowRoot,
        "auto-open previously visible panel",
      );
      await until(
        () => dock.querySelectorAll(".translated").length === 1,
        "restore only the last selection",
      );
      must(
        dock.querySelector(".translated").textContent.startsWith("很多问题"),
        "wrong selection after restart",
      );
      dock.querySelector('[aria-label="查看本篇译文"]').click();
      must(dock.querySelectorAll(".translated").length === 10, "lost earlier translations");
      const marks = item.getAnnotations();
      must(
        marks.some(
          (n) =>
            n.annotationComment ===
            "很多问题，小模型就可以独立解答。\n我的问题：哪些情况不需要切换？",
        ),
        "lost native comment after restart",
      );
      must(
        marks.some(
          (n) => n.annotationType === "underline" && n.annotationComment === config.phrases[4][1],
        ),
        "lost underline",
      );
      must(dock.querySelector(".terms .number").textContent === "1", "lost glossary");
      must(dock.querySelector(".reader").dataset.theme === "white", "lost preferences");
      must(!calls.length, "network request on restart");
      checkpoint("Zotero restarted; paper, annotations, vocabulary and preferences restored");
      await snap(win, "restart");
      const addon = await AddonManager.getAddonByID(config.addonID);
      const doc = r._iframeWindow.document;
      await addon.disable();
      await until(
        () =>
          !win.document.querySelector("[data-lume-reader]") && !doc.querySelector(".lume-toggle"),
        "disable without restart",
      );
      must(
        box(r._iframe)[2] === box(r._iframe.parentElement)[2],
        "reader width leaked after disable",
      );
      await sleep(250);
      await addon.enable();
      await until(
        () =>
          win.document.querySelector("[data-lume-reader]")?.shadowRoot.querySelector(".translated"),
        "enable while PDF is open",
      );
      must(
        doc.querySelectorAll(".lume-toggle").length === 1,
        "duplicate toolbar entries after enable",
      );
      must(!calls.length, "re-enable sent a request");
      checkpoint(
        "Disable and re-enable on an open PDF restores one toolbar and no network request",
      );
      const restored = win.document.querySelector("[data-lume-reader]").shadowRoot;
      const nativeComments = () =>
        item
          .getAnnotations()
          .map((n) => n.annotationComment)
          .sort()
          .join("|");
      const beforeClear = nativeComments();
      must(beforeClear.includes("逐句笔记"), "lost the multi-sentence note after restart");
      for (const label of ["更多", "清除本篇译文", "清除译文"]) {
        restored.querySelector('[aria-label="' + label + '"]').click();
      }
      await until(() => restored.querySelector(".empty"), "clear local readings");
      must(nativeComments() === beforeClear, "clearing the paper removed or changed native notes");
      must(
        restored.querySelector(".terms .number").textContent === "1",
        "clearing translations removed glossary",
      );
      must(!calls.length, "clearing the cache triggered a request");
      checkpoint("Clear all translations without altering native comments or glossary");
      const byLabel = (label) => restored.querySelector('[aria-label="' + label + '"]');
      byLabel("切换翻译引擎").click();
      byLabel("本地测试").click();
      byLabel("暂停划选翻译").click();
      byLabel("更多").click();
      byLabel("阅读设置").click();
      for (const label of ["选区弹窗语言", "翻译方向"]) {
        const select = byLabel(label);
        select.value = "en";
        select.dispatchEvent(new win.Event("change", { bubbles: true }));
      }
      await snap(win, "language-settings");
      byLabel("关闭窗口").click();
      Zotero.Prefs.set("ZoteroPDFTranslate.enablePopup", false);
      const view = r._internalReader._primaryView;
      await view.initializedPromise;
      await r.navigate({ pageIndex: 0 });
      await until(() => view._pdfPages?.[0]?.chars?.length, "restart PDF chars");
      await sleep(650);
      await drag(view, config.phrases[5][0]);
      const trigger = await until(
        () => doc.querySelector(".lume-translate"),
        "English Lume button",
      );
      must(trigger.textContent === "Translate", "popup language is not English");
      must(!restored.querySelector(".translated"), "paused AI produced a new result");
      await snap(win, "en-button");
      trigger.click();
      const retry = await until(
        () => doc.querySelector(".lume-retry"),
        "AI failure shown inside selection",
      );
      must(retry.textContent === "Retry", "retry language");
      must(
        doc.querySelectorAll(".lume-copy-action:disabled").length === 2,
        "untranslated content is copyable",
      );
      retry.click();
      const result = await until(
        () => doc.querySelector(".lume-result"),
        "retry an explicit AI request",
      );
      must(result.value === "Use $x_i$ and $y^2$.", "formula delimiters in inline result");
      must(
        restored.querySelector(".translated").textContent === result.value,
        "mismatched AI result",
      );
      must(!calls.length, "AI failure triggered fallback");
      await snap(win, "en-result");
      verifyCopies(
        result,
        doc.querySelectorAll(".lume-copy-action"),
        config.phrases[5][0],
        result.value,
      );
      must(beforeClear === nativeComments(), "manual translation modified native comments");
      checkpoint(
        "English popup and translation direction, AI error and retry, math normalization and restored effort",
      );
      view._setSelectionRanges();
      byLabel("更多").click();
      byLabel("阅读设置").click();
      const direction = byLabel("翻译方向");
      direction.value = "zh-CN";
      direction.dispatchEvent(new win.Event("change", { bubbles: true }));
      byLabel("关闭窗口").click();
      byLabel("恢复划选翻译").click();
      await sleep(300);
      await r.navigate({ pageIndex: 1 });
      await until(() => view._pdfPages[1]?.chars?.length, "paragraph page ready");
      await sleep(800);
      await drag(
        view,
        config.phrases
          .slice(9, 12)
          .map((row) => row[0])
          .join(" "),
        1,
      );
      const rows = () =>
        Array.from(restored.querySelectorAll(".translated"), (e) => e.textContent).join("");
      await until(() => rows() === "第一句。第二句。第三句。", "one ordered paragraph response");
      doc.querySelector(".lume-translate").click();
      await until(
        () => doc.querySelector(".lume-result")?.value === "第一句。\n第二句。\n第三句。",
        "same AI paragraph in popup",
      );
      view._setSelectionRanges();
      restored.querySelector(".body").focus();
      byLabel("编辑译文").click();
      byLabel("修订原文").value = "A fair comparison starts here.";
      await snap(win, "edit-source");
      byLabel("用修改后的原文重译").click();
      await until(() => rows() === "清理后的译文。第二句。第三句。", "retranslate cleaned source");
      must(nativeComments() === beforeClear, "source cleanup changed native PDF comments");
      checkpoint(
        "One AI call for the entire selection, reordered reply, popup reuse and corrected source retranslation",
      );
      win.Zotero_Tabs.close(r.tabID);
      await sleep(800);
      report.success = true;
      return;
    }
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", config.paperTitle);
    await parent.saveTx();
    const item = await Zotero.Attachments.importFromFile({
      parentItemID: parent.id,
      file: config.sample,
      contentType: "application/pdf",
    });
    const r = await Zotero.Reader.open(item.id);
    await r._initPromise;
    const view = r._internalReader._primaryView;
    await view.initializedPromise;
    await until(() => view._pdfPages?.[0]?.chars?.length, "PDF chars");
    const doc = r._iframeWindow.document;
    if (config.hot) {
      must(!doc.querySelector(".lume-toggle"), "plugin already active before install");
      const install = await AddonManager.getInstallForFile(
        Zotero.File.pathToFile(config.installFile),
      );
      must(install.addon?.id === config.addonID, "unrecognized local XPI");
      await install.install();
      checkpoint("Install packed XPI into the disposable profile with a PDF already open");
    }
    const btn = await until(() => doc.querySelector(".lume-toggle"), "toolbar button");
    checkpoint("Zotero loaded XPI and opened a PDF");
    // Ask the real Zotero updater to parse the release asset, served on loopback.
    const { AddonUpdateChecker } = ChromeUtils.importESModule(
      "resource://gre/modules/addons/AddonUpdateChecker.sys.mjs",
    );
    const installed = await AddonManager.getAddonByID(config.addonID);
    const expectedURL =
      config.update.update_link.split("/releases/")[0] + "/releases/latest/download/updates.json";
    must(
      installed.updateURL === expectedURL && installed.providesUpdatesSecurely,
      "update channel",
    );
    const updates = await new Promise((resolve, reject) => {
      AddonUpdateChecker.checkForUpdates(
        config.addonID,
        new URL("/updates.json", config.local).href,
        {
          onUpdateCheckComplete: resolve,
          onUpdateCheckError: (code) => reject(new Error("Update check failed: " + code)),
        },
      );
    });
    const next = await AddonUpdateChecker.getNewestCompatibleUpdate(updates, { version: "0.1.0" });
    must(
      next?.version === installed.version &&
        next.updateURL === config.update.update_link &&
        next.updateHash === config.update.update_hash,
      "missing or incorrect upgrade",
    );
    must(
      !(await AddonUpdateChecker.getNewestCompatibleUpdate(updates, installed)),
      "same-version update",
    );
    checkpoint("Zotero accepts the update for an older version and skips the installed version");
    report.initial = box(r._iframe);
    btn.click();
    let dock = await until(
      () => win.document.querySelector("[data-lume-reader]")?.shadowRoot,
      "open panel",
      3200,
    );
    const find = (sel) => dock.querySelector(sel);
    const click = (label, scope = dock) => {
      if (scope.classList?.contains("sentence"))
        scope.querySelector(".body").focus({ preventScroll: true });
      const el = scope.querySelector('[aria-label="' + label + '"]');
      must(!!el, "missing " + label);
      el.click();
    };
    await until(() => find(".reader"), "reader mounted");
    await sleep(700);
    report.bounds = {
      pdf: box(r._iframe),
      panel: box(dock.host),
      parent: box(r._iframe.parentNode),
      surface: box(find(".reader")),
    };
    report.css = [
      win.getComputedStyle(r._iframe.parentNode).display,
      win.getComputedStyle(r._iframe.parentNode).flexDirection,
    ];
    report.fixtureChars = view._pdfPages[0].chars.length;
    must(report.bounds.pdf[2] + report.bounds.panel[2] === report.initial[2], "panel overlaps PDF");
    await until(() => find(".banner"), "first-use conflict banner");
    must(find(".banner").textContent.includes("批注"), "expected comment warning");
    find(".banner").click();
    must(find(".notice").textContent.includes("自动翻译注释"), "preference name not shown");
    must(
      Zotero.Prefs.get("ZoteroPDFTranslate.enableComment") === true,
      "competing preference changed by Lume",
    );
    await snap(win, "compatibility");
    if (config.bridge) {
      click("打开原插件设置");
      const prefs = await until(
        () => Services.wm.getMostRecentWindow("zotero:pref"),
        "Translate settings window",
      );
      const check = await until(
        () => prefs.document.getElementById("zoteropdftranslate-enableComment"),
        "Translate comment checkbox",
      );
      await until(
        () => check.checked && check.getBoundingClientRect().width > 0,
        "visible enabled checkbox",
      );
      check.click();
      await until(() => !Zotero.Prefs.get("ZoteroPDFTranslate.enableComment"), "checkbox applied");
      prefs.close();
      win.focus();
      await sleep(400);
      checkpoint(
        "Open Translate for Zotero preferences and switch off its comment option in the isolated profile",
      );
    } else Zotero.Prefs.set("ZoteroPDFTranslate.enableComment", false);
    click("重新检查");
    await until(() => !find(".banner"), "clear first-use warning");
    await snap(win, "empty");
    must(calls.length === 0, "opening the reader sent a request");
    must(find(".engine").textContent === "Bing", "unexpected default engine");
    checkpoint("No request on open");

    const phrase = (...ids) => ids.map((i) => config.phrases[i][0]).join(" ");
    const out = () => Array.from(dock.querySelectorAll(".translated"), (node) => node.textContent);
    click("暂停划选翻译");
    await drag(view, phrase(0, 1, 2));
    must(calls.length === 0 && !out().length, "paused selection sent text");
    const manual = await until(
      () => doc.querySelector(".lume-popup button.lume-translate"),
      "manual Lume button",
    );
    if (config.bridge)
      must(
        doc.querySelector(".selection-popup .wide-button:not(.lume-translate)"),
        "native provider button missing",
      );
    must(
      manual.classList.contains("wide-button") && !!manual.querySelector("svg"),
      "missing wide translation button or icon",
    );
    must(
      Math.abs(box(manual)[2] - box(manual.closest(".section"))[2]) < 3,
      "translation button is not full width",
    );
    report.popupLanguage = manual.textContent;
    await snap(win, "manual");
    const readerBox = r._iframe.getBoundingClientRect();
    const triggerBox = manual.getBoundingClientRect();
    for (const type of ["mousemove", "mousedown", "mouseup"]) {
      win.windowUtils.sendMouseEvent(
        type,
        readerBox.x + triggerBox.x + triggerBox.width / 2,
        readerBox.y + triggerBox.y + triggerBox.height / 2,
        0,
        1,
        0,
      );
    }
    await until(() => out().length === 3, "explicit translation after paused selection");
    const result = await until(
      () => doc.querySelector(".lume-popup .lume-result"),
      "in-place translation",
    );
    must(result.value === out().join("\n") && result.readOnly, "popup does not match dock");
    must(
      doc.querySelectorAll(".lume-popup .lume-copy-action:enabled").length === 3,
      "popup copy actions",
    );
    must(calls.length === 3 && !manual.isConnected, "unexpected duplicate translation");
    await until(() => find(".toast").hidden, "manual toast cleared");
    await snap(win, "translated");
    await snap(win, "selection", report.bounds.panel[1]);
    verifyCopies(
      view._iframeWindow.document.body,
      doc.querySelectorAll(".lume-copy-action"),
      phrase(0, 1, 2),
      result.value,
    );
    verifyCopies(
      find(".body"),
      dock.querySelectorAll(".lume-copy-action"),
      phrase(0, 1, 2),
      result.value,
    );
    checkpoint("Three shortcut and button clipboard formats in the PDF frame, popup and sidebar");
    click("恢复划选翻译");
    checkpoint("Paused selection is local; manual translation works alongside the provider popup");
    report.outputs = out();
    report.toasts = find(".toast")?.textContent;
    report.details = Array.from(
      dock.querySelectorAll(".detail,.error"),
      (node) => node.textContent,
    );
    await snap(win, "first");
    must(out().length === 3, "three translations");
    must(!find(".detail"), "expected exact positions");
    must(!item.getAnnotations().length, "plain selection created native notes");
    checkpoint("Mouse gestures, sentence boundaries and selection coordinates");
    // Test both Chinese selection surfaces using the same three-sentence result.
    const rightClickWord = (el, word) => {
      const owner = el.ownerDocument;
      const w = owner.defaultView;
      if (el.localName === "textarea") {
        const start = el.value.indexOf(word);
        el.focus();
        el.setSelectionRange(start, start + word.length);
      } else {
        const text = el.firstChild;
        const start = text.data.indexOf(word);
        must(start >= 0, "missing term in fixture");
        const selection = w.getSelection();
        selection.removeAllRanges();
        const range = owner.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + word.length);
        selection.addRange(range);
      }
      el.dispatchEvent(
        new w.MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 120,
          clientY: 150,
        }),
      );
    };
    rightClickWord(result, "路由器");
    const popupTerm = await until(
      () => doc.querySelector(".lume-context button"),
      "popup term context action",
    );
    popupTerm.click();
    await until(() => find(".term-source"), "popup term dialog");
    must(find(".term-source").textContent === phrase(1), "wrong source sentence for popup term");
    click("取消");
    rightClickWord(dock.querySelectorAll(".translated")[1], "路由器");
    const termMenu = await until(() => find(".lume-context button"), "sidebar context action");
    termMenu.click();
    await until(() => find(".term-source"), "sidebar term dialog");
    must(find(".term-source").textContent === phrase(1), "wrong source sentence for sidebar term");
    find('[aria-label="英文原词"]').value = "router";
    await snap(win, "translated-term");
    click("保存术语");
    click("本篇术语");
    must(find(".term-row").textContent.includes("保留英文"), "English retention not saved");
    click("router");
    click("删除术语");
    click("删除");
    click("关闭窗口");
    win.getSelection().removeAllRanges();
    must(calls.length === 3, "term selection made an extra request");
    checkpoint("Right-click Chinese in a multi-line popup and the sidebar, save an English term");
    const paragraph = out().join("\n");
    // Clear the native range before dragging inside it, otherwise Zotero
    // starts dragging the previously selected text.
    view._setSelectionRanges();
    await until(() => !doc.querySelector(".selection-popup"), "dismiss paragraph popup");
    await drag(view, phrase(1));
    const middle = () => find(".current.flash .translated")?.textContent === config.phrases[1][1];
    must(middle() && out().join("\n") === paragraph, "reselection lost paragraph");
    await sleep(2500);
    must(middle(), "sentence highlight expired while selected");
    await snap(win, "paragraph-focus", report.bounds.panel[1]);
    doc.querySelector(".lume-translate").click();
    await until(
      () => doc.querySelector(".lume-result")?.value === config.phrases[1][1],
      "single sentence popup",
    );
    must(middle() && out().join("\n") === paragraph, "popup replaced the paragraph");
    view._setSelectionRanges();
    await until(() => !doc.querySelector(".selection-popup"), "dismiss sentence popup");
    await drag(view, phrase(2));
    must(
      find(".current.flash .translated")?.textContent === config.phrases[2][1] &&
        out().join("\n") === paragraph &&
        calls.length === 3,
      "focus did not move within the paragraph",
    );
    checkpoint(
      "Sentence reselection keeps all three translations and moves the highlight without requests",
    );
    await drag(view, phrase(3, 4, 5));
    await until(
      () => out().length === 3 && out()[0] === config.phrases[3][1],
      "replace first group with new selection",
    );
    const appendSelection = async () => {
      view._onOpenViewContextMenu({ x: 120, y: 150 });
      const item = await until(
        () => win.document.querySelector('menuitem[label="拼接在上次之后"]'),
        "Zotero append command",
      );
      item.doCommand();
      item.closest("menupopup")?.hidePopup();
      await sleep(180);
    };
    await appendSelection();
    must(
      out().join("\n") ===
        config.phrases
          .slice(0, 6)
          .map((r) => r[1])
          .join("\n"),
      "append lost previous selection",
    );
    must(calls.length === 6, "append translated cached text twice");
    await snap(win, "appended");
    checkpoint("Native PDF context menu appends after automatic translation");
    await drag(view, phrase(6));
    await until(
      () => out().length === 1 && out()[0] === config.phrases[6][1],
      "latest selection only",
    );
    must(calls.length === 7, "missing translations");
    const same = doc.querySelector(".lume-translate");
    must(!!same, "missing manual trigger during automatic translation");
    same.click();
    await until(
      () => doc.querySelector(".lume-result")?.value === out()[0],
      "popup reuses automatic request",
    );
    must(calls.length === 7, "popup duplicated an automatic request");
    checkpoint("Multi-sentence selection replaced in place, cached popup and dock share requests");
    const row = (i) => dock.querySelectorAll(".sentence")[i];
    click("编辑译文", row(0));
    const sourceField = () => find('[aria-label="修订原文"]');
    sourceField().value = "WATERMARK " + phrase(6);
    click("保存修改");
    await until(() => find(".overlay").hidden, "save source without translating");
    click("编辑译文", row(0));
    must(sourceField().value.startsWith("WATERMARK ") && calls.length === 7, "source edit lost");
    click("恢复 PDF 原文");
    must(sourceField().value === phrase(6), "wrong PDF source");
    click("取消");
    // Keep the remainder of the existing cache checks at their original counts.
    click("编辑译文", row(0));
    sourceField().value = phrase(6);
    find('[aria-label="修订译文"]').value = "自定义译文";
    click("保存修改");
    await until(() => find(".overlay").hidden, "save original and translation");
    click("编辑译文", row(0));
    find('[aria-label="修订译文"]').value = config.phrases[6][1];
    click("保存修改");
    await until(() => find(".overlay").hidden, "restore sample translation");
    checkpoint("Edit a source independently, restore PDF text, and save both fields");
    await until(() => find(".toast").hidden, "temporary message cleared");
    view._setSelectionRanges();
    await until(() => !doc.querySelector(".selection-popup"), "dismiss expanded popup");
    await drag(view, phrase(4));
    view._setSelectionRanges();
    await sleep(120);
    must(out().length === 1 && out()[0] === config.phrases[4][1], "single cached sentence");
    await snap(win, "current", report.bounds.panel[1]);
    click("查看本篇译文");
    must(out().length === 7, "seven sentences in history");
    const hoverStart = win.performance.now();
    row(4).dispatchEvent(new win.PointerEvent("pointerenter"));
    report.hoverMs = win.performance.now() - hoverStart;
    report.hover = JSON.parse(JSON.stringify(view._highlightedPosition?.rects ?? []));
    await snap(win, "reading");
    await snap(win, "reader", report.bounds.panel[1]);
    must(report.hover?.length >= 1, "hover failed");
    row(4).dispatchEvent(new win.PointerEvent("pointerleave"));
    must(!view._highlightedPosition, "hover did not clear");
    row(2).querySelector(".body").click();
    await sleep(75);
    must(!!view._highlightedPosition, "reverse navigation failed");
    checkpoint("Backlink, hover and cleanup");
    await sleep(750);
    await drag(view, "routing policy");
    must(out().length === 1 && calls.length === 7, "term created a request or history stayed open");
    must(
      row(0).classList.contains("current") && out()[0] === config.phrases[5][1],
      "wrong sentence location",
    );
    checkpoint("A term re-selects its translated sentence without a new request");
    await drag(view, phrase(0));
    must(out().length === 1 && calls.length === 7, "cache miss");
    checkpoint("Repeated sentence served from cache");
    report.outputs = out();

    const color = await until(
      () => doc.querySelector(".selection-popup .color-button"),
      "color palette",
    );
    color.click();
    const note = await until(
      () => item.getAnnotations().find((n) => n.annotationText === phrase(0)),
      "native highlight",
    );
    await until(() => note.annotationComment, "translation inside native highlight", 4500);
    report.comment = note.annotationComment;
    must(note.annotationComment === config.phrases[0][1], "wrong comment");
    must(calls.length === 7, "duplicate translation after saving annotation");
    checkpoint("Native highlight receives cached translation");
    // The in-memory annotationComment is populated before saveTx finishes.
    // Wait for the committed link before the test performs a second save.
    await until(() => row(0).querySelector(".saved"), "committed highlight");
    note.annotationComment += "\n我的问题：哪些情况不需要切换？";
    await note.saveTx();
    must(note.annotationComment.endsWith("哪些情况不需要切换？"), "initial note not saved");
    click("编辑译文", row(0));
    find('[aria-label="修订译文"]').value = "很多问题，小模型就可以独立解答。";
    click("保存修改");
    await until(
      () => find(".overlay").hidden && note.annotationComment.startsWith("很多问题"),
      "annotation edit",
    );
    must(note.annotationComment.endsWith("哪些情况不需要切换？"), "damaged personal comment");
    checkpoint("Native comment preserved through revision");
    click("查看本篇译文");
    click("保存高亮和译文", row(3));
    await until(() => item.getAnnotations().length === 2, "bookmark");
    await until(() => row(3).querySelector(".saved"), "bookmark marker");
    must(
      item
        .getAnnotations()
        .some(
          (n) => n.annotationText === phrase(3) && n.annotationComment === config.phrases[3][1],
        ),
      "bookmark mismatch",
    );
    checkpoint("Lume bookmark creates native annotation with comment");
    click("阅读样式");
    click("夜读");
    click("增大字号");
    must(find(".reader").dataset.theme === "night", "theme not applied");
    await snap(win, "night");
    click("关闭窗口");
    await until(() => find(".toast").hidden, "saved toast cleared");
    await snap(win, "saved", report.bounds.panel[1]);
    click("收起微光");
    await sleep(200);
    must(!win.document.querySelector("[data-lume-reader]"), "panel not unmounted");
    must(box(r._iframe)[2] === report.initial[2], "width not restored");
    await sleep(450);
    await drag(view, phrase(1, 2));
    const closed = await until(() => doc.querySelector(".lume-translate"), "closed dock popup");
    const sentenceRange = glyphRange(view, phrase(1, 2));
    const rangeEdge = (glyph, side) =>
      view.getClientRectForPopup(
        Components.utils.cloneInto(
          {
            pageIndex: 0,
            rects: [Array.from(glyph.rect)],
          },
          view._iframeWindow,
        ),
      )[side] + view._iframe.getBoundingClientRect().top;
    const topEdge = rangeEdge(sentenceRange[0], 1),
      bottomEdge = rangeEdge(sentenceRange.at(-1), 3);
    closed.click();
    await until(
      () =>
        doc.querySelector(".lume-result")?.value ===
        config.phrases
          .slice(1, 3)
          .map((r) => r[1])
          .join("\n"),
      "standalone popup uses cache",
    );
    must(!win.document.querySelector("[data-lume-reader]"), "popup unexpectedly opened sidebar");
    must(box(r._iframe)[2] === report.initial[2], "popup changed reader width");
    const expanded = doc.querySelector(".selection-popup");
    const afterExpand = expanded.getBoundingClientRect();
    report.placement = { topEdge, bottomEdge, popup: box(expanded) };
    await snap(win, "inline-only");
    must(
      afterExpand.bottom < topEdge || afterExpand.top > bottomEdge,
      "expanded popup obstructs source",
    );
    view._setSelectionRanges();
    checkpoint("Standalone popup shows results without opening or resizing the sidebar");
    const start = win.performance.now();
    btn.click();
    await until(
      () =>
        win.document.querySelector("[data-lume-reader]")?.shadowRoot.querySelectorAll(".translated")
          .length === 2,
      "restore",
      3500,
    );
    report.restoreMs = win.performance.now() - start;
    must(calls.length === 7, "restore triggered new request");
    checkpoint("Close restores width; SQLite cache restores the last group without translation");
    await sleep(400);

    dock = win.document.querySelector("[data-lume-reader]").shadowRoot;
    click("阅读样式");
    click("纯白");
    click("关闭窗口");
    await sleep(450);
    await drag(view, phrase(4));
    doc.querySelector(".selection-popup .underline").click();
    await sleep(120);
    doc.querySelector(".selection-popup .color-button").click();
    await until(
      () =>
        item
          .getAnnotations()
          .some(
            (n) => n.annotationType === "underline" && n.annotationComment === config.phrases[4][1],
          ),
      "underline with translation",
    );
    checkpoint("Zotero native underline writes translation");
    await drag(view, "routing policy");
    const addTerm = await until(() => doc.querySelector(".lume-popup .lume-term"), "term popup");
    addTerm.click();
    await until(() => find('[aria-label="指定译法"]'), "term form");
    must(find('[aria-label="原词"]').value === "routing policy", "term text mismatch");
    find('[aria-label="指定译法"]').value = "路由策略";
    click("保存术语");
    await until(() => find(".terms .number").textContent === "1", "glossary");
    must(row(0).textContent.includes("术语已变更"), "term invalidation");
    click("查看本篇译文");
    checkpoint("PDF selection to paper glossary with selective invalidation");
    Zotero.Prefs.set("ZoteroPDFTranslate.enableComment", true);
    await until(() => find(".banner"), "conflict banner");
    must(
      Zotero.Prefs.get("ZoteroPDFTranslate.enableComment") === true,
      "competing plugin was modified",
    );
    Zotero.Prefs.set("ZoteroPDFTranslate.enableComment", false);
    await until(() => !find(".banner"), "end conflict");
    checkpoint("Conflict warning reflects preference changes");
    view._setSelectionRanges();
    click("更多");
    click("翻译服务");
    click("添加 AI 服务");
    const fill = (name, value) => {
      find('[aria-label="' + name + '"]').value = value;
    };
    fill("服务名称", "本地测试");
    fill("API 地址", config.local);
    fill("模型", "qa-model");
    fill("API Key", "dummy-qa");
    const selectEffort = find('[aria-label="思考强度"]');
    must(
      selectEffort.localName === "select" && selectEffort.value === "",
      "reasoning menu default",
    );
    selectEffort.value = "high";
    selectEffort.dispatchEvent(new win.Event("change", { bubbles: true }));
    must(find('[aria-label="温度"]').disabled, "temperature still enabled");
    await snap(win, "reasoning");
    click("测试连接");
    await until(() => !find('[aria-label="测试连接"]').disabled, "loopback connection");
    report.ai =
      Array.from(dock.querySelectorAll(".profile .tip")).find((el) =>
        el.textContent.includes("连接成功"),
      )?.textContent ?? "";
    must(report.ai.includes("连接成功"), "loopback failed");
    click("保存并启用");
    await sleep(350);
    report.savedKey = find(".toast").textContent;
    await until(() => find(".engine").textContent.includes("本地测试"), "AI service");
    const pref = Zotero.Prefs.get("lume.settings.v1");
    must(
      !pref.includes("dummy-qa") && !pref.includes(config.paperTitle),
      "unexpected private data in prefs",
    );
    must(JSON.parse(pref).profiles[0].reasoningEffort === "high", "reasoning effort not saved");
    click("重新翻译", row(2));
    await until(
      () => row(2).textContent.includes("测试服务已收到选中的句子"),
      "stored credential request",
    );
    click("切换翻译引擎");
    click("Bing");
    checkpoint("Loopback AI and credentials separate from preferences");
    await sleep(200);

    for (const [engine, id] of [
      ["Google", "google"],
      ["Google API", "googleapi"],
      ["Bing", "bing"],
      ["CNKI", "cnki"],
    ]) {
      click("切换翻译引擎");
      click(engine);
      click("重新翻译", row(1));
      await until(() => calls.at(-1)?.service === id, "service: " + id, 3500);
      await until(() => !find(".summary").textContent.includes("翻译中"), "translation returned");
      must(!row(1).querySelector(".error"), "engine failed: " + id);
    }
    checkpoint("Explicit Google, Google API, Bing, CNKI service selection");
    const beforeBatch = calls.length;
    await drag(view, phrase(1, 2));
    (
      await until(
        () => doc.querySelector(".selection-popup .color-button"),
        "multi-sentence palette",
      )
    ).click();
    const batch = await until(
      () => item.getAnnotations().find((n) => n.annotationText === phrase(1, 2)),
      "multi-sentence annotation",
    );
    await until(() => batch.annotationComment, "multi-sentence comment");
    must(out().length === 2, "annotation changed the selected group");
    click("查看本篇译文");
    must(
      batch.annotationComment === out().slice(1, 3).join("\n"),
      "wrong multi-sentence translation order",
    );
    must(
      calls.length === beforeBatch && out().length === 7,
      "duplicate translation for a cached passage",
    );
    await until(
      () => row(1).querySelector(".saved") && row(2).querySelector(".saved"),
      "committed multi-sentence link",
    );
    batch.annotationComment += "\n逐句笔记";
    await batch.saveTx();
    must(batch.annotationComment.endsWith("\n逐句笔记"), "initial batch note not saved");
    click("编辑译文", row(1));
    find('[aria-label="修订译文"]').value = "遇到难题，路由器可以请更大的模型帮忙。";
    click("保存修改");
    await until(
      () => find(".overlay").hidden && batch.annotationComment.startsWith("遇到难题"),
      "update first line of multi-sentence note",
    );
    must(
      batch.annotationComment === out().slice(1, 3).join("\n") + "\n逐句笔记",
      "changed other sentence or personal note",
    );
    checkpoint(
      "A two-sentence selection produces one native comment; editing one line preserves the rest",
    );
    click("切换翻译引擎");
    click("Google");
    await r.navigate({ pageIndex: 1 });
    await until(() => view._pdfPages[1]?.chars?.length, "second page rendered");
    await sleep(800);
    await drag(view, phrase(12), 1);
    await drag(view, phrase(9), 1);
    must(
      out().length === 1 && out()[0] === config.phrases[9][1],
      "new column stacked on older translations",
    );
    click("查看本篇译文");
    must(
      out()[7] === config.phrases[9][1] && out()[8] === config.phrases[12][1],
      "two-column source order",
    );
    const container = view._iframeWindow.document.getElementById("viewerContainer");
    container.scrollTop = container.scrollHeight;
    await sleep(420);
    const before = calls.length;
    await drag(view, phrase(16), 1, true);
    click("查看本篇译文");
    must(
      out()[9] === config.phrases[16][1] && calls.length === before,
      "cache across repeated occurrences",
    );
    checkpoint("Two-column reading order and repeated source at a second position");
    await snap(win, "columns");
    row(0).querySelector(".body").click();
    await sleep(600);
    must(view._highlightedPosition?.pageIndex === 0, "cross-page navigation");
    await sleep(250);
    await IOUtils.writeJSON(marker, { id: item.id });
    win.Zotero_Tabs.close(r.tabID);
    await sleep(1150);
    must(!win.document.querySelector("[data-lume-reader]"), "panel leaked after tab close");
    const longFile = PathUtils.join(config.root, "long.pdf");
    if (await IOUtils.exists(longFile)) await longBookQA(win, item, longFile, calls);
    report.success = true;
  } catch (e) {
    report.error = String(e);
    report.stack = String(e.stack).slice(0, 1200);
  } finally {
    try {
      await IOUtils.writeJSON(config.status, report);
    } finally {
      Services.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
    }
  }
}

// The 100 pages are 50 copies of our own two-page document. Seed 350 real
// sentence coordinates in a *second* attachment, in the disposable profile.
// This measures a cache restore, not 350 requests or a full-paper translation.
async function longBookQA(win, original, file, calls) {
  const item = await Zotero.Attachments.importFromFile({ file, contentType: "application/pdf" });
  const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
  const db = await Sqlite.openConnection({
    path: PathUtils.join(config.profile, "lume-v1.sqlite"),
  });
  const key = (item) => item.libraryID + "/" + item.key;
  const lines = [];
  try {
    const [row] = await db.execute("SELECT payload FROM papers WHERE id=:id", {
      id: key(original),
    });
    const paper = JSON.parse(row.getResultByName("payload"));
    const first = paper.lines.filter((l) => l.position.pageIndex === 0);
    must(first.length === 7, "unexpected first page fixture length");
    for (let pageIndex = 0; pageIndex < 100; pageIndex += 2) {
      for (const line of first)
        lines.push({
          ...line,
          id: pageIndex + "-" + line.id,
          position: { ...line.position, pageIndex },
          pageLabel: String(pageIndex + 1),
          sortIndex: String(pageIndex).padStart(5, "0") + line.sortIndex.slice(5),
        });
    }
    await db.execute("INSERT INTO papers (id,payload) VALUES (:id,:payload)", {
      id: key(item),
      payload: JSON.stringify({
        version: 1,
        lines,
        terms: [],
        links: [],
        lastId: lines.at(-1).id,
      }),
    });
  } finally {
    await db.close();
  }
  const count = calls.length;
  const reader = await Zotero.Reader.open(item.id);
  await reader._initPromise;
  const view = reader._internalReader._primaryView;
  await view.initializedPromise;
  await until(() => view._pdfPages?.[0]?.chars?.length, "first page of long document");
  const btn = await until(
    () => reader._iframeWindow.document.querySelector(".lume-toggle"),
    "long reader toggle",
  );
  must(
    !win.document.querySelector("[data-lume-reader]"),
    "another attachment inherited open-panel preference",
  );
  const now = () => win.performance.now();
  const start = now();
  const mounted = new Promise((resolve) => {
    const observer = new win.MutationObserver(() => {
      const root = win.document.querySelector("[data-lume-reader]")?.shadowRoot;
      if (root?.querySelector(".current")) {
        observer.disconnect();
        resolve(root);
      }
    });
    observer.observe(reader._iframe.parentNode, { childList: true });
  });
  btn.click();
  const root = await Promise.race([mounted, sleep(4000).then(() => null)]);
  must(!!root, "long reader failed to mount");
  const ms = now() - start;
  must(
    root.querySelectorAll(".sentence").length === 1,
    "legacy cache must restore only the focused line",
  );
  root.querySelector('[aria-label="查看本篇译文"]').click();
  const all = root.querySelectorAll(".sentence");
  must(all.length === 350, "incomplete long cache restore");
  must(root.querySelector(".terms .number").textContent === "0", "other document glossary leaked");
  const last = all[all.length - 1];
  must(last.classList.contains("current"), "lost last active sentence");
  const boundary = root.querySelector(".pages").getBoundingClientRect();
  const box = last.getBoundingClientRect();
  must(
    box.top >= boundary.top - 1 && box.bottom <= boundary.bottom + 1,
    "restored item is not visible",
  );
  report.longBook = {
    sentences: all.length,
    mountMs: ms,
    layoutMs: now() - start,
    nodes: root.querySelectorAll("*").length,
  };
  const viewer = view._iframeWindow.PDFViewerApplication.pdfViewer;
  const nav = () => ({
    showing: viewer.currentPageNumber,
    total: viewer.pagesCount,
    resident: Object.keys(view._pdfPages),
    highlighted: view._highlightedPosition?.pageIndex,
    last: root.querySelector(".current")?.dataset.id,
    width: viewer.container?.clientWidth,
    top: viewer.container?.scrollTop,
    zoom: viewer.currentScale,
  });
  report.navigation = [nav()];
  last.querySelector(".body").click();
  await sleep(60);
  report.navigation.push(nav());
  await sleep(600);
  report.navigation.push(nav());
  await snap(win, "long-nav");
  await until(() => view._pdfPages[98]?.chars?.length, "navigate from page 1 to page 99");
  await sleep(400);
  await drag(view, config.phrases[0][0], 98);
  must(
    root.querySelectorAll(".sentence").length === 1 &&
      root.querySelector(".current")?.dataset.id === all[343].dataset.id,
    "repeated sentence located on wrong page",
  );
  must(calls.length === count, "network traffic on long document restore or reselection");
  await snap(win, "long");
  win.Zotero_Tabs.close(reader.tabID);
  await sleep(700);
  must(!win.document.querySelector("[data-lume-reader]"), "leaked second panel");
  checkpoint("100 pages, 350 cached sentences, restore, navigation and per-attachment isolation");
}
