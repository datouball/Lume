import type { Host } from "./host.ts";
import { UI } from "./kit.ts";
import { isMac, shortcut } from "./copy.ts";
import {
  type Line,
  type Profile,
  type ServiceID,
  type Term,
  names,
  defaults,
  efforts,
  type ReasoningEffort,
  message,
  serviceName,
  sourceOf,
  Notice,
} from "../core/model.ts";
import { selectedText } from "./selection.ts";
import { identity, matched, term } from "../core/terms.ts";
import { validateProfile } from "../core/services.ts";
import { clean } from "../core/text.ts";

export class Menus {
  ui: UI;
  host: Host;
  layer: HTMLElement;
  dialog: HTMLElement;
  toast: (s: string) => void;
  change: () => void;
  private returnFocus?: HTMLElement;
  private page = "";
  private back?: () => void;
  constructor(ui: UI, host: Host, toast: (s: string) => void, change: () => void) {
    this.ui = ui;
    this.host = host;
    this.toast = toast;
    this.change = change;
    this.layer = ui.e("div", "overlay");
    this.layer.hidden = true;
    this.dialog = ui.e("section", "sheet");
    this.dialog.tabIndex = -1;
    this.dialog.setAttribute("role", "dialog");
    this.dialog.setAttribute("aria-modal", "true");
    this.layer.append(this.dialog);
    this.layer.addEventListener("click", (e) => {
      if (e.target === this.layer) this.hide();
    });
    this.dialog.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.back ? this.back() : this.hide();
      } else if (e.key === "Tab") {
        const focusable = Array.from(
          this.dialog.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,[tabindex='0']",
          ),
        );
        if (!focusable.length) return;
        const index = focusable.indexOf(e.target as HTMLElement);
        if (e.shiftKey && index <= 0) {
          focusable.at(-1)?.focus();
          e.preventDefault();
        } else if (!e.shiftKey && index === focusable.length - 1) {
          focusable[0]?.focus();
          e.preventDefault();
        }
      }
    });
  }
  get open() {
    return !this.layer.hidden;
  }
  hide() {
    this.layer.hidden = true;
    this.dialog.replaceChildren();
    this.page = "";
    this.back = undefined;
    this.change();
    this.returnFocus?.focus({ preventScroll: true });
  }
  private show(
    title: string,
    content: HTMLElement,
    back?: () => void,
    compact = false,
    focus?: HTMLElement,
  ) {
    const { ui } = this;
    if (!this.open)
      this.returnFocus =
        ((this.layer.getRootNode() as ShadowRoot).activeElement as HTMLElement) ?? undefined;
    this.back = back;
    this.dialog.replaceChildren(
      ui.e(
        "div",
        "sheet-title",
        back && ui.iconButton("返回", "back", back),
        ui.e("h2", "grow", title),
        ui.iconButton("关闭窗口", "close", () => this.hide()),
      ),
      content,
    );
    this.page = title;
    this.dialog.setAttribute("aria-label", title);
    this.layer.className = compact ? "overlay dropdown" : "overlay";
    this.layer.hidden = false;
    this.change();
    this.dialog.scrollTop = 0;
    (focus || this.dialog).focus({ preventScroll: true });
  }
  private confirm(
    title: string,
    copy: string,
    action: string,
    run: () => unknown,
    back?: () => void,
    danger = false,
  ) {
    const { ui } = this;
    const ok = ui.btn(
      action,
      async () => {
        ok.disabled = true;
        try {
          await run();
          if (this.page === title) this.hide();
        } finally {
          ok.disabled = false;
        }
      },
      danger ? "danger" : "primary",
    );
    this.show(
      title,
      ui.e(
        "div",
        "form",
        ui.tip(copy),
        ui.e(
          "div",
          "actions",
          ui.btn("取消", () => (back ? back() : this.hide()), "secondary"),
          ok,
        ),
      ),
      back,
    );
  }

  engine() {
    const { ui, host } = this;
    const settings = host.settings();
    const content = ui.e("div", "menu");
    if (host.demo) {
      content.append(
        ui.tip("试读使用随页附带的中英文例句，不访问任何在线服务。安装插件后可切换真实引擎。"),
      );
    } else {
      const row = (id: ServiceID, label: string) => {
        const chosen = settings.engine === id;
        const button = ui.btn(
          label,
          () => {
            host.configure({ engine: id });
            this.hide();
            this.toast("新选区使用 " + label + "，已有译文保留。");
          },
          "menu-row service" + (chosen ? " chosen" : ""),
          ui.e("span", "grow", label),
          chosen && ui.icon("check"),
        );
        button.setAttribute("aria-pressed", String(chosen));
        return button;
      };
      content.append(ui.e("div", "menu-kicker", "Translate for Zotero"));
      for (const [id, label] of Object.entries(names)) content.append(row(id as ServiceID, label));
      if (!host.flags().provider)
        content.append(ui.tip("使用以上服务需要启用 Translate for Zotero。"));
      content.append(ui.divider());
      if (settings.profiles.length) content.append(ui.e("div", "menu-kicker", "自定义 AI"));
      for (const p of settings.profiles) content.append(row(p.id, p.name));
      content.append(ui.row("管理翻译服务", "service", () => this.services(() => this.engine())));
    }
    this.show("翻译引擎", content, undefined, true);
  }

  appearance() {
    const { ui, host } = this;
    const p = host.settings();
    const content = ui.e("div", "form appearance");
    const update = (patch: Partial<typeof p>) => {
      const scroll = this.dialog.scrollTop;
      host.configure(patch);
      this.appearance();
      this.dialog.scrollTop = scroll;
    };
    const group = (
      title: string,
      options: Record<string, string>,
      value: string,
      apply: (s: string) => void,
      cls = "",
    ) => {
      const row = ui.e("div", "seg " + cls);
      for (const [k, name] of Object.entries(options)) {
        const btn = ui.btn(
          name,
          () => apply(k),
          value === k ? "selected" : "",
          cls === "themes" && ui.e("span", "swatch " + k),
          name,
        );

        btn.dataset.option = k;
        btn.setAttribute("aria-pressed", String(value === k));
        row.append(btn);
      }
      return ui.e("div", "setting", ui.e("span", "caption", title), row);
    };
    const smaller = ui.iconButton("减小字号", "minus", () => update({ size: p.size - 1 }));
    const larger = ui.iconButton("增大字号", "plus", () => update({ size: p.size + 1 }));
    smaller.disabled = p.size <= 14;
    larger.disabled = p.size >= 28;
    content.append(
      group(
        "纸张",
        { paper: "暖纸", white: "纯白", night: "夜读" },
        p.theme,
        (k) =>
          update({
            theme: k as typeof p.theme,
            font: k === "white" ? "sans" : k === "paper" ? "serif" : p.font,
          }),
        "themes",
      ),
      group(
        "字体",
        { serif: "宋体", sans: "苹方", kai: "楷体" },
        p.font,
        (k) => update({ font: k as typeof p.font }),
        "fonts",
      ),
      ui.e(
        "div",
        "size-row",
        ui.e("span", "caption grow", "字号"),
        smaller,
        ui.e("output", "", p.size + " px"),
        larger,
      ),
      group("行距", { "1.55": "紧凑", "1.85": "舒展", "2.15": "宽松" }, String(p.leading), (k) =>
        update({ leading: Number(k) }),
      ),
      ui.btn(
        "恢复默认排版",
        () => {
          const { font, size, leading, theme } = defaults();
          update({ font, size, leading, theme });
        },
        "text-action",
      ),
    );
    this.show("阅读样式", content, undefined, true);
  }

  more() {
    const { ui, host } = this;
    const content = ui.e(
      "div",
      "menu",
      ui.row("本篇术语", "book", () => this.glossary(), String(host.book.paper.terms.length)),
      !host.demo && ui.row("翻译服务", "service", () => this.services()),
      ui.row("阅读设置", "config", () => this.settings()),
      ui.row("使用说明", "help", () => this.help()),
      ui.divider(),
      ui.btn(
        "清除本篇译文",
        () =>
          this.confirm(
            "清除本篇译文",
            "将移除本机保存的译文和手动修改。术语表与 Zotero 中的批注会保留。",
            "清除译文",
            () => host.book.remove(),
            () => this.more(),
            true,
          ),
        "menu-row quiet-danger",
        ui.icon("trash"),
        "清除本篇译文",
      ),
    );
    this.show("更多", content, undefined, true);
  }
  settings() {
    const { host, ui } = this;
    const p = host.settings(),
      flags = host.flags();
    const body = ui.e(
      "div",
      "form",
      ui.field(
        "选区弹窗语言",
        ui.select(
          "选区弹窗语言",
          { auto: host.demo ? "跟随浏览器" : "跟随 Zotero", zh: "中文", en: "English" },
          p.popupLanguage,
          (popupLanguage) => host.configure({ popupLanguage }),
        ),
      ),
      !host.demo &&
        ui.field(
          "翻译方向",
          ui.select(
            "翻译方向",
            { "zh-CN": "English → 简体中文", en: "中文 → English" },
            p.target,
            (target) => host.configure({ target }),
          ),
        ),
      ui.toggle("划选后自动翻译", p.autoSelect, (v) => host.configure({ autoSelect: v })),
      ui.tip(
        host.demo
          ? "关闭后可点击例句，或划选后点「翻译」。"
          : "关闭后，点击选区内带绿色图标的「翻译」或 Translate 即可翻译。右栏收起时也能使用。",
      ),
      ui.toggle("新建高亮、下划线时写入译文", p.autoComment, (v) =>
        host.configure({ autoComment: v }),
      ),
      ui.tip(
        "仅在面板打开时生效。即使暂停划选翻译，新建高亮也会请求缺少的译文。手动修订和重译会同步到关联批注，保留另起一行的个人评论。",
      ),
    );
    if (flags.comment || flags.auto) body.append(this.conflictInfo());
    body.append(
      ui.divider(),
      ui.e("h3", "", "数据与费用"),
      ui.tip(
        host.demo
          ? "试读数据保存在浏览器本机。示例批注不会写入 Zotero。"
          : "AI 翻译会发送选中文字、论文标题（如有）和命中的术语。免密翻译不附带标题。多句选区会整段发送给 AI，再按句显示，AI 可能收费。缓存与术语保存在当前 Zotero 配置目录。",
      ),
    );
    this.show("阅读设置", body, () => this.more());
  }
  conflictInfo() {
    const { ui, host } = this;
    const flags = host.flags();
    const what = [flags.auto ? "自动翻译选择内容" : "", flags.comment ? "自动翻译注释" : ""]
      .filter(Boolean)
      .join("、");
    return ui.e(
      "div",
      "notice",
      ui.e("strong", "", "避免重复翻译"),
      ui.tip(
        `Translate for Zotero 已开启「${what}」。微光会暂停相应自动操作。请在 Zotero 设置中打开「翻译」，关闭上述选项。仍需保留插件本身。`,
      ),
      host.openProviderSettings && ui.btn("打开原插件设置", host.openProviderSettings, "outline"),
      ui.btn(
        "重新检查",
        () => {
          this.hide();
          this.change();
          const f = host.flags();
          this.toast(f.auto || f.comment ? "原插件的自动翻译仍在运行" : "可使用微光自动翻译。");
        },
        "text-action",
      ),
    );
  }
  help() {
    const { ui, host } = this;
    const keys = [0, 1, 2].map((i) => shortcut(i, isMac(ui.doc)));
    const c = ui.e(
      "div",
      "form",
      ui.e("h3", "", "选句与回看"),
      ui.tip(
        host.demo
          ? "点击或划选左侧例句，右侧会显示预置译文。同一句重复选择只定位一次。"
          : "打开微光后，划选可复制的 PDF 正文即可翻译。划选已译句中的词，可直接添加术语。",
      ),
      ui.tip(
        "指向译文可预览原文位置，单击可跳回原文。双击可修订原文和译文，或用清理后的原文重译。点击空白处取消临时高亮。",
      ),
      ui.tip(
        "重选段内一句时，右栏保留整段并高亮对应译句。选中新文字，右键选择「拼接在上次之后」可接着读。点「历史」查看本篇译文。",
      ),
      ui.e("h3", "", "复制当前选区"),
      ui.tip(
        keys[0] +
          " 复制原文，" +
          keys[1] +
          " 复制译文，" +
          keys[2] +
          " 复制双语。双语文本先放原文，空一行后放译文。",
      ),
      ui.e("h3", "", "保存与修订"),
      ui.tip(
        host.demo
          ? "书签按钮仅模拟保存。若要测试原生批注，请安装 XPI。"
          : "书签按钮保存原文高亮与译文。也可以用 Zotero 自带的高亮或下划线工具。删除本地译文不会删除原生批注。",
      ),
      ui.e("h3", "", "本篇术语"),
      ui.tip(
        "选中中文译文里的词，右键点「设为术语」，确认英文原词后，后续翻译会保留英文。勾选「更新本篇已有译文」会发起新请求，保留手动修订和原有批注。",
      ),
      ui.e("div", "version", "Lume · 微光   " + __LUME_VERSION__),
    );
    this.show("使用说明", c, () => this.more());
  }
  clearLine(l: Line) {
    this.confirm(
      "移除本句",
      "仅移除本地译文，已保存的 Zotero 批注不会被删除。",
      "移除",
      () => this.host.book.remove(l.id),
      undefined,
      true,
    );
  }
  edit(l: Line) {
    const { host, ui } = this;
    const original = ui.e("textarea", "field edit-input");
    original.rows = 4;
    original.value = sourceOf(l);
    original.maxLength = 12000;
    original.setAttribute("aria-label", "修订原文");
    const input = ui.e("textarea", "field edit-input");
    input.rows = 5;
    input.value = l.translation;
    input.placeholder = "在此填写译文";
    input.setAttribute("aria-label", "修订译文");
    const save = ui.btn(
      "保存修改",
      async () => {
        await host.book.edit(l, input.value, original.value);
        this.hide();
      },
      "primary",
    );
    for (const field of [original, input])
      field.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.isComposing) save.click();
      });
    const retry = ui.btn(
      "用修改后的原文重译",
      async () => {
        const source = original.value;
        if (!clean(source)) throw new Notice("请填写原文。");
        if (input.value !== l.translation || l.edited) {
          this.confirm(
            "重新翻译",
            "重译将替换手动修改的译文。",
            "重新翻译",
            () => {
              this.hide();
              return host.book.retranslate(l, source);
            },
            () => this.show("编辑原文与译文", content, undefined, false, input),
          );
          return;
        }
        this.hide();
        await host.book.retranslate(l, source);
      },
      "outline",
      ui.icon("retry", 15),
      "用修改后的原文重译",
    );
    const content = ui.e(
      "div",
      "form",
      ui.field("原文", original),
      ui.btn(
        "恢复 PDF 原文",
        () => {
          original.value = l.text;
          original.focus();
        },
        "inline",
      ),
      ui.field("译文", input),
      retry,
      ui.tip(
        host.demo
          ? "离线试读只支持内置例句。修改原文后可恢复原句再重译。"
          : "仅修改微光中的原文。重译使用当前引擎，AI 服务可能收费。",
      ),
      host.book.isSaved(l.id) &&
        host.settings().autoComment &&
        ui.tip("已关联高亮。译文将同步到批注，保留你另起一行追加的评论。"),
      ui.e(
        "div",
        "actions",
        ui.iconButton("移除本句", "trash", () => this.clearLine(l), "push-left"),
        ui.btn("取消", () => this.hide(), "secondary"),
        save,
      ),
    );
    this.show("编辑原文与译文", content, undefined, false, input);
  }
  retry(l: Line) {
    const { host } = this;
    if (!l.edited) return host.book.retry(l);
    const name = host.demo ? "示例译文" : serviceName(host.settings());
    this.confirm("重新翻译", `将使用 ${name} 替换这句手动修订的译文。`, "重新翻译", () =>
      host.book.translate(l),
    );
  }
  glossary() {
    const { host, ui } = this;
    const { terms } = host.book.paper;
    const content = ui.e(
      "div",
      "form",
      ui.tip("仅用于当前 PDF。点击术语可更改译法或保留原文。"),
      ui.btn("添加术语", () => this.termForm(), "outline", ui.icon("plus", 15), "添加术语"),
    );
    for (const t of terms) {
      const row = ui.btn(
        t.source,
        () => this.termForm(t.source, t),
        "term-row",
        ui.e(
          "span",
          "",
          ui.e("strong", "", t.source),
          ui.e("span", "subtle", t.keep ? "保留英文" : t.target),
        ),
        ui.icon("edit", 15),
      );
      content.append(row);
    }
    if (!terms.length) content.append(ui.tip("在英文原文中选一个专业词汇，也可以从选区直接添加。"));
    const count = host.book.affected.length;
    if (count)
      content.append(
        ui.btn(
          "更新 " + count + " 句受影响的译文",
          () =>
            this.confirm(
              "更新本篇译文",
              `按当前引擎重新翻译 ${count} 句。自定义 AI 可能收费。已修订的译文与原生批注会保留。`,
              "开始更新",
              () => {
                this.hide();
                return host.book.refreshTerms();
              },
              () => this.glossary(),
            ),
          "outline",
        ),
      );
    this.show("本篇术语", content, () => this.more());
  }
  translatedTerm(word: string, sentence: string) {
    const { ui, host } = this;
    const { terms, lines } = host.book.paper;
    const candidates = matched(sentence, terms)
      .filter((t) => t.target === word)
      .map((t) => t.source);
    if (!candidates.length) {
      for (const line of lines) {
        const source = sourceOf(line);
        if (
          line.target !== "en" &&
          line.translation === word &&
          source.length <= 120 &&
          matched(sentence, [term(source, "", true)]).length
        )
          candidates.push(source);
      }
    }
    const unique = [...new Set(candidates.map(identity))];
    const input = ui.input(
      "英文原词",
      unique.length === 1 ? candidates[0] : "",
      "点选下方英文，或输入原词",
    );
    input.maxLength = 120;
    const quote = ui.e("div", "original term-source");
    for (const token of sentence.split(
      /([\p{Script=Latin}\d_]+(?:[-’'][\p{Script=Latin}\d_]+)*)/u,
    )) {
      if (/\p{Script=Latin}/u.test(token)) quote.append(ui.e("span", "", token));
      else quote.append(token);
    }
    quote.addEventListener("mouseup", (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      const value = selectedText(quote) || (target.localName === "span" ? target.textContent : "");
      if (value) input.value = value;
    });
    const save = ui.btn(
      "保存术语",
      () => {
        if (!/\p{Script=Latin}/u.test(input.value)) throw new Notice("请选择对应的英文原词。");
        const rule = term(input.value, "", true);
        if (!matched(sentence, [rule]).length)
          throw new Notice("请从原句中选择完整的英文单词或短语。");
        const old = terms.find((t) => identity(t.source) === identity(rule.source));
        const apply = () => {
          host.book.setTerm(rule);
          this.hide();
          this.toast("后续翻译将保留英文「" + rule.source + "」");
        };
        if (old && !old.keep && old.target !== word) {
          this.confirm(
            "更改本篇术语",
            "「" + rule.source + "」原来译为「" + old.target + "」，是否改为保留英文？",
            "保留英文",
            apply,
            open,
          );
        } else apply();
      },
      "primary",
    );
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) save.click();
    });
    const content = ui.e(
      "div",
      "form",
      ui.tip("为「" + word + "」选择英文原词。点选单词或拖选短语。"),
      quote,
      ui.field("英文原词", input),
      ui.tip("本篇 PDF 后续翻译将保留该英文原词，已有译文不变。"),
      ui.e(
        "div",
        "actions",
        ui.btn("取消", () => this.hide(), "secondary"),
        save,
      ),
    );
    const open = () => this.show("设为术语", content, undefined, false, input);
    open();
  }
  termForm(source = "", existing?: Term) {
    const { ui, host } = this;
    const current =
      existing || host.book.paper.terms.find((t) => identity(t.source) === identity(source));
    const original = ui.input("原词", current?.source ?? clean(source), "如 inference cost");
    const translated = ui.input("指定译法", current?.target ?? "", "如 推理成本");
    original.maxLength = 120;
    translated.maxLength = 200;
    let keep = !!current?.keep;
    let refresh = false;
    translated.disabled = keep;
    const save = ui.btn(
      "保存术语",
      async () => {
        const t = term(original.value, translated.value, keep);
        host.book.setTerm(t, current?.source);
        this.hide();
        const count = host.book.affected.length;
        this.toast(refresh && count ? `正在更新 ${count} 句译文` : "已保存到本篇术语");
        if (refresh) await host.book.refreshTerms();
      },
      "primary",
    );
    const drop =
      current &&
      ui.iconButton(
        "删除术语",
        "trash",
        () =>
          this.confirm(
            "删除术语",
            "后续翻译将不再使用这条规则，已有译文会保留。",
            "删除",
            () => {
              host.book.deleteTerm(current.source);
              this.glossary();
            },
            () => this.termForm(source, current),
            true,
          ),
        "push-left",
      );
    const content = ui.e(
      "div",
      "form",
      ui.field("原词", original),
      ui.field("指定译法", translated),
      ui.toggle("保留英文原文", keep, (v) => {
        keep = v;
        translated.disabled = v;
      }),
      ui.toggle("更新本篇已有译文", false, (v) => {
        refresh = v;
      }),
      ui.tip("只更新受影响且未经手动修改的句子。已有批注保留。使用 AI 可能产生费用。"),
      ui.e(
        "div",
        "actions",
        drop,
        ui.btn("取消", () => this.hide(), "secondary"),
        save,
      ),
    );
    translated.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) save.click();
    });
    this.show(
      current ? "修改术语" : "添加术语",
      content,
      () => this.glossary(),
      false,
      source && !keep ? translated : original,
    );
  }

  services(back = () => this.more()) {
    const { host, ui } = this;
    const body = ui.e(
      "div",
      "form",
      ui.e("h3", "", "Translate for Zotero"),
      ui.tip(
        host.flags().provider
          ? "已连接。可在顶部菜单选择 Google、Google API、Bing 或 CNKI。"
          : "启用 Translate for Zotero 后可使用 Google、Google API、Bing 和 CNKI。也可以独立配置 AI。",
      ),
    );
    if (host.flags().comment || host.flags().auto) body.append(this.conflictInfo());
    body.append(
      ui.divider(),
      ui.e("h3", "", "自定义 AI"),
      ui.tip("兼容 OpenAI Chat Completions。不同服务的计费方式可能不同。"),
    );
    for (const p of host.settings().profiles)
      body.append(ui.row(p.name, "edit", () => this.profile(p)));
    body.append(
      ui.btn("添加 AI 服务", () => this.profile(), "outline", ui.icon("plus", 15), "添加 AI 服务"),
    );
    this.show("翻译服务", body, back);
  }
  profile(current?: Profile) {
    if (this.host.demo) return;
    const { ui, host } = this;
    const id = current?.id ?? (`ai:${host.uid()}` as const);
    const name = ui.input("服务名称", current?.name, "服务名称");
    const model = ui.input("模型", current?.model, "服务方提供的模型 ID");
    const base = ui.input("API 地址", current?.base, "https://example.com/v1", "url");
    const saved = !!current && host.hasSecret(current);
    const token = ui.input(
      "API Key",
      "",
      saved ? "已保存，留空保留原密钥" : "本机服务可留空",
      "password",
    );
    token.autocomplete = "new-password";
    const temp = ui.input("温度", String(current?.temperature ?? 0.2), "0.2", "number");
    temp.step = "0.1";
    temp.min = "0";
    temp.max = "2";
    const seconds = ui.input("超时", String(current?.seconds ?? 30), "30", "number");
    seconds.min = "3";
    seconds.max = "180";
    const choices = {
      "": "模型默认",
      ...Object.fromEntries(
        Object.entries(efforts).map(([key, label]) => [key, label + " · " + key]),
      ),
    } as Record<ReasoningEffort | "", string>;
    const effort = ui.select("思考强度", choices, current?.reasoningEffort ?? "");
    const effortTip = ui.tip("");
    const updateEffort = () => {
      temp.disabled = !!effort.value && effort.value !== "none";
      if (temp.disabled && (!temp.value || Number(temp.value) < 0 || Number(temp.value) > 2)) {
        temp.value = String(current?.temperature ?? 0.2);
      }
      effortTip.textContent = temp.disabled
        ? "开启思考后不发送温度。若模型不支持此档位，请改回「模型默认」。"
        : "「模型默认」不发送思考强度参数。可用档位取决于服务和模型。";
    };
    effort.addEventListener("change", updateEffort);
    updateEffort();
    let clear = false;
    const info = ui.tip(
      "本机允许 HTTP。API Key 单独保存在 Zotero 登录管理器内。更换地址需重新填写密钥。",
    );
    const draft = () => {
      if (!temp.value || !seconds.value) throw new Notice("请填写温度和超时。");
      return validateProfile({
        id,
        name: name.value,
        model: model.value,
        base: base.value,
        temperature: Number(temp.value),
        seconds: Number(seconds.value),
        ...(effort.value && { reasoningEffort: effort.value as ReasoningEffort }),
      });
    };
    const save = ui.btn(
      "保存并启用",
      async () => {
        save.disabled = true;
        try {
          await host.saveProfile(draft(), token.value, clear);
          token.value = "";
          this.hide();
          this.toast("已启用 " + name.value);
        } finally {
          save.disabled = false;
        }
      },
      "primary",
    );
    const test = ui.btn(
      "测试连接",
      async () => {
        const d = draft();
        test.disabled = true;
        test.textContent = "测试中…";
        info.textContent = "正在发送一条例句…";
        try {
          info.textContent =
            "连接成功。译文为「" + (await host.testProfile(d, token.value, clear)) + "」";
        } catch (e) {
          info.textContent = message(e);
        } finally {
          test.disabled = false;
          test.textContent = "测试连接";
        }
      },
      "secondary",
    );
    const drop =
      current &&
      ui.iconButton(
        "删除服务",
        "trash",
        () =>
          this.confirm(
            "删除翻译服务",
            "将删除此配置和对应的本机密钥。已保存的译文会保留。",
            "删除",
            async () => {
              await host.removeProfile(current);
              this.services();
            },
            () => this.profile(current),
            true,
          ),
        "push-left",
      );
    const content = ui.e(
      "div",
      "form profile",
      ui.field("服务名称", name),
      ui.field("API 地址", base),
      ui.field("模型", model),
      ui.field("API Key", token),
      saved &&
        ui.toggle("清除已存密钥", false, (v) => {
          clear = v;
          token.disabled = v;
        }),
      ui.e("div", "pair", ui.field("温度", temp), ui.field("超时（秒）", seconds)),
      ui.field("思考强度", effort),
      effortTip,
      info,
      ui.tip(
        "测试只发送固定例句，不含论文标题。正式翻译会附上论文标题（如有）帮助理解术语。两者都可能产生费用。",
      ),
      ui.e("div", "actions", drop, test, save),
    );
    this.show(current ? "编辑 AI 服务" : "添加 AI 服务", content, () => this.services());
  }
}
