import { Book, updatedComment } from "../src/core/book.ts";
import { Queue } from "../src/core/services.ts";
import {
  blank,
  defaults,
  Notice,
  type Passage,
  type Paper,
  type Preferences,
  type Line,
} from "../src/core/model.ts";
import { identity } from "../src/core/terms.ts";
import { UI } from "../src/ui/kit.ts";
import { TranslationPopup, englishPopup } from "../src/ui/popup.ts";
import { pairOf } from "../src/ui/copy.ts";
import { contextActions } from "../src/ui/selection.ts";
import { Panel } from "../src/ui/panel.ts";
import type { Host } from "../src/ui/host.ts";
import examples from "./reading.json";

const get = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const root = get(".work"),
  aside = get("aside"),
  mount = get("#panel");
const ui = new UI(document, (e) => panel.toast(e instanceof Notice ? e.message : "未完成操作"));
const key = "lume.offline.sample.1";
const uid = () => crypto.randomUUID();
const source = (i: number) => get('[data-en="' + i + '"]');
const findIndex = (line: Passage) => Number(line.sortIndex.split("|")[1]);
const sheets = get(".sheets");
const popup = get("#quick");
const cards = examples.map(([text], i): Passage => {
  const page = Number(i > 8);
  return {
    text,
    pageLabel: String(page + 1),
    sortIndex: `0000${page}|${String(i).padStart(6, "0")}|00000`,
    position: { pageIndex: page, rects: [[25, 600 - i * 20, 425, 615 - i * 20]] },
  };
});
const dictionary: Record<string, string> = {
  "small model": "小模型",
  "larger model": "更大的模型",
  model: "模型",
  "inference cost": "推理成本",
  "routing policy": "路由策略",
  router: "路由器",
  agent: "智能体",
  test: "测试",
  "new evidence": "新线索",
  "failed test": "测试失败",
  baseline: "基线",
  budget: "预算",
  "same state": "相同的状态",
  input: "输入",
  "tool history": "工具调用历史",
  quality: "质量",
  routing: "路由",
  tool: "工具",
  evidence: "线索",
  state: "状态",
  policy: "策略",
  "error message": "错误信息",
};
let settings: Preferences = defaults();
let paper: Paper = blank();
let comments: Record<string, string> = {};
let first = true;
try {
  const raw = localStorage.getItem(key);
  if (raw) {
    const data = JSON.parse(raw);
    if (
      data.paper.version === 1 &&
      Array.isArray(data.paper.lines) &&
      data.paper.lines.every((l: Line) => cards[findIndex(l)]?.text === l.text)
    ) {
      paper = data.paper;
      settings = { ...settings, ...data.settings };
      comments = data.comments;
      first = false;
    }
  }
} catch {
  /* A restricted file URL can run without storage. */
}
function save() {
  try {
    localStorage.setItem(key, JSON.stringify({ settings, paper, comments }));
  } catch {
    /* memory-only demo */
  }
}
const style = (width: number) => {
  if (!width) {
    document.documentElement.style.removeProperty("--dock");
    return;
  }
  document.documentElement.style.setProperty(
    "--dock",
    Math.round(Math.max(286, Math.min(width, innerWidth * 0.55))) + "px",
  );
};
if (!first) style(settings.width);
const book = new Book({
  key,
  paper,
  settings: () => settings,
  uid,
  allowNotes: () => true,
  queue: new Queue(),
  store: {
    async load() {
      return paper;
    },
    async save() {
      save();
    },
  },
  provider: async ({ source, terms }) => {
    const row = examples.find((x) => x[0] === source);
    if (!row) throw new Notice("此页仅提供例句试读。");
    let translation = row[1];
    let warning: string | undefined;
    for (const t of terms) {
      const old = dictionary[identity(t.source)];
      if (old && translation.includes(old))
        translation = translation.replaceAll(old, () => t.target);
      else if (!translation.includes(t.target)) warning = "该术语暂无示例对照，可手动编辑。";
    }
    return { translation, warning };
  },
  notes: {
    async create(p, comment) {
      const id = String(findIndex(p));
      comments[id] = comment;
      save();
      return id;
    },
    async replace(link, next) {
      const replacement = updatedComment(comments[link.key] || "", link.written, next);
      if (replacement === null) return "changed";
      comments[link.key] = replacement;
      save();
      return "updated";
    },
  },
});
function mark(id: number | undefined, kind: "lit" | "aim", jump = false) {
  document.querySelectorAll(".en." + kind).forEach((n) => n.classList.remove(kind));
  if (id === undefined) return;
  const el = source(id);
  el.classList.add(kind);
  if (jump) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}
function toggle(open: boolean) {
  root.classList.toggle("closed", !open);
  aside.hidden = !open;
  get("#toggle").classList.toggle("selected", open);
  get("#toggle").setAttribute("aria-pressed", String(open));
  if (!open) {
    mark(undefined, "lit");
    mark(undefined, "aim");
    popup.hidden = true;
  }
}
const host: Host = {
  book,
  uid,
  settings: () => settings,
  configure: (patch) => {
    settings = { ...settings, ...patch };
    save();
    panel.render();
  },
  flags: () => ({ auto: false, comment: false, provider: false }),
  copy: async (text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      throw new Notice("当前浏览器未授权复制，请直接选中译文复制。");
    }
  },
  navigate: (l) => {
    popup.hidden = true;
    mark(findIndex(l), "aim", true);
  },
  hover: (l) => mark(l ? findIndex(l) : undefined, "lit"),
  close: () => toggle(false),
  saveProfile: async () => {},
  hasSecret: () => false,
  testProfile: async () => "",
  removeProfile: async () => {},
  demo: true,
};
const panel = new Panel(mount, host, (w, commit) => {
  if (innerWidth <= 760) return;
  style(w);
  if (commit) {
    settings.width = w === 0 ? 0 : aside.clientWidth;
    save();
  }
});
function refreshSaved() {
  for (const el of document.querySelectorAll<HTMLElement>(".en")) {
    const note = comments[el.dataset.en!];
    el.classList.toggle("saved", !!note);
    el.title = note ? "示例批注 · " + note : "点击查看对应译文";
  }
}
book.watch((c) => {
  if (c.focus) {
    const line = book.line(c.focus);
    if (line) mark(findIndex(line), "aim");
  }
  refreshSaved();
});
function select(ids: number[], explicit = false) {
  toggle(true);
  if (panel.menus.open) panel.menus.hide();
  const allow = settings.autoSelect || explicit;
  return book.select(
    ids.map((i) => cards[i]),
    { allow, context: panel.context },
  );
}
for (const line of document.querySelectorAll<HTMLElement>("[data-lines]")) {
  for (const raw of line.dataset.lines!.split(",")) {
    const id = Number(raw);
    const el = ui.e("span", "en", examples[id][0]);
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.dataset.en = raw;
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        void select([id], true);
      }
    });
    el.addEventListener("click", () => {
      if (!window.getSelection()?.isCollapsed) return;
      popup.hidden = true;
      void select([id], true);
    });
    if (line.childNodes.length) line.append(" ");
    line.append(el);
  }
}
const idsOf = (range: Range) =>
  Array.from(sheets.querySelectorAll<HTMLElement>(".en"))
    .filter((el) => range.intersectsNode(el))
    .map((el) => Number(el.dataset.en));
let before: readonly string[] = [];
let selectedIds: number[] = [];
sheets.addEventListener("contextmenu", (e) => {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const ids = idsOf(selection.getRangeAt(0));
  if (!ids.length || !before.length || ids.join() !== selectedIds.join()) return;
  contextActions(ui, e, [
    [
      "拼接在上次之后",
      () => {
        popup.hidden = true;
        return book.select(
          ids.map((i) => cards[i]),
          { appendTo: before, exact: true },
        );
      },
    ],
  ]);
});
let activePopup: TranslationPopup | undefined;
let quickRect: DOMRect | undefined;
function placeQuick() {
  const rect = quickRect;
  if (!rect || popup.hidden) return;
  const x = rect.left + (rect.width - popup.offsetWidth) / 2;
  const y = rect.top - popup.offsetHeight - 7;
  popup.style.left = Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, x)) + "px";
  popup.style.top =
    Math.max(8, Math.min(innerHeight - popup.offsetHeight - 8, y > 8 ? y : rect.bottom + 7)) + "px";
}
new ResizeObserver(placeQuick).observe(popup);
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || panel.menus.open || document.querySelector("dialog[open]")) return;
  if (!popup.hidden && activePopup?.expanded) activePopup.handleKey(e);
  else if (!aside.hidden) panel.handleKey(e);
});
sheets.addEventListener("pointerup", (event) => {
  if (event.button !== 0) return;
  const current = getSelection();
  if (!current?.rangeCount || current.isCollapsed) return;
  const r = current.getRangeAt(0);
  const ids = idsOf(r);
  if (!ids.length) return;
  const text = current.toString().trim();
  const rect = r.getBoundingClientRect();
  before = panel.context;
  selectedIds = ids;
  void select(ids);
  activePopup = new TranslationPopup(ui, {
    source: ids.map((i) => cards[i].text).join(" "),
    english: englishPopup(settings.popupLanguage, navigator.language),
    copy: host.copy,
    translate: async () => {
      const lines = await select(ids, true);
      return { ...pairOf(lines), pairs: lines.map((l) => pairOf([l])) };
    },
    translatedTerm: (word, source) => {
      popup.hidden = true;
      panel.menus.translatedTerm(word, source);
    },
    term:
      ids.length === 1 && text && text.length <= 120
        ? () => {
            current.removeAllRanges();
            popup.hidden = true;
            panel.menus.termForm(text);
          }
        : undefined,
  });
  quickRect = rect;
  popup.replaceChildren(activePopup.el);
  popup.hidden = false;
  placeQuick();
});
document.addEventListener("pointerdown", (e) => {
  const el = e.target as Element;
  if (!popup.contains(el)) popup.hidden = true;
  if (el.closest(".source") && !el.closest("button,#quick,.en")) {
    panel.clearFocus();
    mark(undefined, "aim");
  }
});
get(".logotype").prepend(ui.icon("mark", 27));
get("#toggle").prepend(ui.icon("fold", 16));
get("#toggle").onclick = () => toggle(aside.hidden);
get("#reset").prepend(ui.icon("retry", 15));
const dialog = get<HTMLDialogElement>("#confirm");
get("#reset").onclick = () => dialog.showModal();
get("#no").onclick = () => dialog.close();
get("#yes").onclick = () => {
  try {
    localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
  location.reload();
};
const prev = get<HTMLButtonElement>("#prev"),
  next = get<HTMLButtonElement>("#next");
prev.append(ui.icon("back", 14));
next.append(ui.icon("next", 14));
prev.onclick = () => get("#one").scrollIntoView({ block: "start" });
next.onclick = () => get("#two").scrollIntoView({ block: "start" });
function onScroll() {
  popup.hidden = true;
  const second =
    get("#two").getBoundingClientRect().top <
    sheets.getBoundingClientRect().top + sheets.clientHeight * 0.55;
  get("#page").textContent = second ? "2 / 2" : "1 / 2";
  prev.disabled = !second;
  next.disabled = second;
}
sheets.addEventListener("scroll", onScroll, { passive: true });
onScroll();
refreshSaved();
if (first) {
  void (async () => {
    book.setTerm({ source: "inference cost", target: "推理成本", keep: false });
    book.setTerm({ source: "routing policy", target: "路由策略", keep: false });
    await select([0, 1, 2, 3, 4, 5, 6], true);
  })();
} else if (paper.lastId) {
  const l = book.line(paper.lastId);
  if (l) mark(findIndex(l), "aim", true);
}
