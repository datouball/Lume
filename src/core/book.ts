import {
  type Line,
  type Link,
  type NativeNotes,
  type Paper,
  type PaperStore,
  type Passage,
  type Preferences,
  type Provider,
  type Term,
  Notice,
  message,
} from "./model.ts";
import { anchor, clean, covers, order } from "./text.ts";
import { matched, fingerprint, identity } from "./terms.ts";
import { Queue } from "./services.ts";

export function compose(lines: Line[]) {
  if (!lines.length || lines.some((l) => !l.translation || l.warning)) {
    throw new Notice("请先补齐译文并确认需要核对的术语。");
  }
  // Annotation comments support a small HTML subset. Never inject service-originated markup.
  return lines
    .map((l) => l.translation)
    .join("\n")
    .trim()
    .normalize()
    .replace(/<(?=\/?[a-z!])/gi, "＜");
}
export function updatedComment(current: string, written: string, next: string) {
  if (!written) return !current.trim() ? next : null;
  if (current === written) return next;
  if (current.startsWith(written + "\n")) return next + current.slice(written.length);
  return null;
}
export type Change = { focus?: string; note?: string; changed?: string };
interface Options {
  key: string;
  paper: Paper;
  store: PaperStore;
  settings: () => Preferences;
  provider: Provider;
  notes: NativeNotes;
  queue: Queue;
  allowNotes: () => boolean;
  uid: () => string;
}
export class Book {
  paper: Paper;
  options: Options;
  listeners = new Set<(change: Change) => void>();
  pending = new Map<string, { work: Promise<void>; termsKey: string }>();
  errors = new Map<string, string>();
  busyNotes = new Set<string>();
  // Keep unfilled links in this session only. A later successful retry can fill
  // the originally requested annotation if its comment is *still* empty.
  private waitingNotes = new Map<string, Link>();
  private writes: Promise<void> = Promise.resolve();
  private notesTail: Promise<unknown> = Promise.resolve();
  private alive = true;
  storageError = false;

  constructor(options: Options) {
    this.options = options;
    this.paper = options.paper;
  }
  watch(fn: (event: Change) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  publish(change: Change = {}) {
    if (!this.alive) return;
    for (const fn of this.listeners) fn(change);
  }
  private persist() {
    const { key, store } = this.options;
    this.writes = this.writes
      .then(async () => {
        const snapshot: Paper = {
          ...this.paper,
          lines: this.paper.lines.filter((l) => l.translation),
        };
        // Detach the snapshot from edits made while an asynchronous write is in progress.
        await store.save(key, JSON.parse(JSON.stringify(snapshot)));
        if (this.storageError) {
          this.storageError = false;
          this.publish();
        }
      })
      .catch(() => {
        this.storageError = true;
        this.publish({ note: "本地缓存写入失败，请先复制重要译文。" });
      });
    return this.writes;
  }
  async flush() {
    await this.writes;
  }
  async close() {
    this.alive = false;
    this.listeners.clear();
    this.pending.clear();
    this.waitingNotes.clear();
    await this.notesTail;
    await this.flush();
  }
  line(id: string) {
    return this.paper.lines.find((l) => l.id === id);
  }
  isSaved(id: string) {
    return this.paper.links.some((l) => l.ids.includes(id));
  }
  stale(l: Line) {
    return !l.edited && l.termsKey !== fingerprint(matched(l.text, this.paper.terms));
  }
  get affected() {
    return this.paper.lines.filter((l) => this.stale(l));
  }
  forgetLink(key: string) {
    this.waitingNotes.delete(key);
    if (!this.paper.links.some((l) => l.key === key)) return;
    this.paper.links = this.paper.links.filter((l) => l.key !== key);
    this.publish();
    void this.persist();
  }
  remember(id: string) {
    if (this.paper.lastId === id || !this.line(id)) return;
    this.paper.lastId = id;
    void this.persist();
  }
  find(p: Passage, subselection = true) {
    const key = anchor(p);
    const page = p.position.pageIndex;
    return (
      this.paper.lines.find((l) => l.position.pageIndex === page && anchor(l) === key) ??
      (subselection
        ? this.paper.lines
            .filter(
              (l) =>
                !l.grouped &&
                (l.position.pageIndex === page ||
                  (l.position.nextPageRects && l.position.pageIndex + 1 === page)) &&
                covers(l, p),
            )
            .sort((a, b) => a.text.length - b.text.length)[0]
        : undefined)
    );
  }
  async select(
    parts: Passage[],
    options: { allow?: boolean; exact?: boolean; focus?: boolean } = {},
  ) {
    if (!this.alive) return [];
    const allow = options.allow ?? true;
    const lines: Line[] = [];
    const needsTranslation = new Set<Line>();
    for (const p of parts) {
      let l = this.find(p, !options.exact && parts.length === 1);
      if (!l && !allow) continue;
      if (!l) {
        l = {
          ...p,
          id: this.options.uid(),
          service: this.options.settings().engine,
          translation: "",
          termsKey: fingerprint(matched(p.text, this.paper.terms)),
        };
        this.paper.lines.push(l);
      }
      lines.push(l);
      if (
        allow &&
        clean(l.text) === clean(p.text) &&
        !l.edited &&
        (!l.translation || this.stale(l))
      ) {
        needsTranslation.add(l);
      }
    }
    if (!lines.length) return [];
    this.paper.lines.sort(order);
    const focus = options.focus === false ? undefined : lines[0].id;
    if (focus) this.remember(focus);
    this.publish({ focus });
    await Promise.all([...needsTranslation].map((l) => this.translate(l, false)));
    return lines;
  }
  async translate(l: Line, syncNotes = true) {
    if (!this.alive || !this.line(l.id)) return;
    const previous = this.pending.get(l.id);
    if (previous) return previous.work;
    const { queue, provider, settings } = this.options;
    const { engine: service, profiles } = settings();
    const terms = matched(l.text, this.paper.terms);
    const termsKey = fingerprint(terms);
    const profile = profiles.find((p) => p.id === service);
    const cached =
      !syncNotes &&
      this.paper.lines.find(
        (other) =>
          other !== l &&
          !other.edited &&
          other.translation &&
          !other.warning &&
          other.text === l.text &&
          other.service === service &&
          other.termsKey === termsKey,
      );
    this.errors.delete(l.id);
    const valid = () =>
      this.alive && this.pending.get(l.id)?.work === work && this.line(l.id) === l;
    const work: Promise<void> = Promise.resolve()
      .then(async () => {
        if (!valid()) return;
        const result = cached
          ? { translation: cached.translation, warning: undefined }
          : await queue.run(
              { source: l.text, terms, service, profile },
              provider,
              () => valid() && (!profile || settings().profiles.includes(profile)),
            );
        if (!valid()) return;
        Object.assign(l, { ...result, service, termsKey, edited: false, warning: result.warning });
        await this.persist();
        if (!result.warning && (syncNotes || this.waitingNotes.size))
          await this.sync(l.id, syncNotes);
      })
      .catch((e) => {
        if (valid()) this.errors.set(l.id, message(e));
      })
      .finally(() => {
        if (this.pending.get(l.id)?.work === work) {
          this.pending.delete(l.id);
          this.publish({ changed: l.id });
        }
      });
    this.pending.set(l.id, { work, termsKey });
    this.publish({ changed: l.id });
    return work;
  }
  async edit(l: Line, translation: string) {
    if (!translation.trim() || translation.length > 32000)
      throw new Notice("译文不能为空或超过 32,000 字符。");
    if (!this.line(l.id)) throw new Notice("这条译文已移除。");
    this.pending.delete(l.id);
    this.errors.delete(l.id);
    Object.assign(l, {
      translation: translation.trim(),
      edited: true,
      warning: undefined,
      termsKey: fingerprint(matched(l.text, this.paper.terms)),
    });
    this.publish({ changed: l.id });
    await this.persist();
    await this.sync(l.id);
  }
  setTerm(rule: Term, previous?: string) {
    const rules = this.paper.terms.filter(
      (t) => identity(t.source) !== identity(previous ?? rule.source),
    );
    if (rules.some((t) => identity(t.source) === identity(rule.source)))
      throw new Notice("已有相同的原词，请直接修改。");
    this.changeTerms([...rules, rule]);
  }
  deleteTerm(source: string) {
    this.changeTerms(this.paper.terms.filter((t) => identity(t.source) !== identity(source)));
  }
  private changeTerms(rules: Term[]) {
    this.paper.terms = rules;
    for (const [id, job] of this.pending) {
      const l = this.line(id);
      if (l && job.termsKey !== fingerprint(matched(l.text, rules))) {
        this.pending.delete(id);
        if (!l.translation) this.errors.set(id, "术语规则已修改，请按新规则重试。");
      }
    }
    this.publish();
    void this.persist();
  }
  async refreshTerms() {
    // User-requested glossary changes only update local, unedited translations.
    await Promise.all(this.affected.map((l) => this.translate(l, false)));
  }
  private withNotes<T>(fn: () => Promise<T>) {
    const result = this.notesTail.then(fn);
    this.notesTail = result.catch(() => {});
    return result;
  }
  private checkNotes() {
    if (!this.options.allowNotes())
      throw new Notice("原插件正在自动翻译批注。请先在其设置中关闭该功能。");
    if (!this.alive) throw new Notice("阅读面板已关闭。");
  }
  async save(l: Line) {
    this.checkNotes();
    if (l.grouped) throw new Notice("此句只能定位到整段，请在 PDF 中单独选中该句后再高亮。");
    if (this.busyNotes.has(l.id)) return;
    this.busyNotes.add(l.id);
    try {
      await this.withNotes(async () => {
        this.checkNotes();
        if (this.isSaved(l.id)) throw new Notice("对应的高亮或下划线已经保存。");
        if (!this.line(l.id) || this.stale(l)) throw new Notice("请先更新此句译文。");
        const written = compose([l]);
        const key = await this.options.notes.create(l, written);
        this.paper.links.push({ key, written, ids: [l.id], source: l.text });
        await this.persist();
        this.publish({ note: "已保存高亮和译文", changed: l.id });
      });
    } finally {
      this.busyNotes.delete(l.id);
    }
  }
  async attach(key: string, source: string, parts: Passage[]) {
    if (!this.canSync() || !parts.length) return;
    const lines = await this.select(parts, { exact: true, focus: false });
    await this.withNotes(async () => {
      if (!this.canSync() || !lines.length || lines.some((l) => !this.line(l.id))) return;
      if (this.paper.links.some((x) => x.key === key)) return;
      const link: Link = { key, source, ids: lines.map((l) => l.id), written: "" };
      this.waitingNotes.set(key, link);
      await this.fillNote(link);
      if (this.waitingNotes.has(key))
        this.publish({ note: "批注已保留。请重试或修订译文，本次阅读中会补写空白评论。" });
    });
  }
  private canSync() {
    return this.alive && this.options.allowNotes() && this.options.settings().autoComment;
  }
  private async fillNote(link: Link) {
    if (!this.canSync() || this.waitingNotes.get(link.key) !== link) return;
    const lines = link.ids.map((id) => this.line(id)).filter((l): l is Line => !!l);
    if (
      lines.length !== link.ids.length ||
      lines.some((l) => !l.translation || this.stale(l) || l.warning)
    )
      return;
    const next = compose(lines);
    const state = await this.options.notes.replace(link, next);
    if (!this.waitingNotes.delete(link.key)) return;
    if (state === "updated") {
      this.paper.links.push({ ...link, written: next });
      await this.persist();
      this.publish({ note: "已将译文写入批注" });
    } else if (state === "changed") this.publish({ note: "已有评论，已保留原内容。" });
  }
  private async sync(id: string, updateSaved = true) {
    if (!this.canSync()) return;
    await this.withNotes(async () => {
      for (const link of this.waitingNotes.values()) {
        if (link.ids.includes(id)) await this.fillNote(link);
      }
      if (!updateSaved) return;
      for (const link of this.paper.links.filter((x) => x.ids.includes(id))) {
        if (!this.canSync()) return;
        const lines = link.ids.map((x) => this.line(x)).filter((x): x is Line => !!x);
        if (lines.length !== link.ids.length || lines.some((l) => this.stale(l) || l.warning))
          continue;
        const next = compose(lines);
        if (next === link.written) continue;
        const state = await this.options.notes.replace(link, next);
        if (state === "updated") {
          link.written = next;
          await this.persist();
        } else if (state === "missing") this.forgetLink(link.key);
        else this.publish({ note: "批注已被手动修改，仅更新了本地译文。" });
      }
    }).catch(() => this.publish({ note: "译文已更新，但未能同步批注。" }));
  }
  async remove(id?: string) {
    const match = (candidate: string) => !id || candidate === id;
    this.paper.lines = this.paper.lines.filter((l) => !match(l.id));
    this.paper.links = this.paper.links.filter((l) => !l.ids.some(match));
    for (const [key, link] of this.waitingNotes)
      if (link.ids.some(match)) this.waitingNotes.delete(key);
    for (const key of this.pending.keys()) if (match(key)) this.pending.delete(key);
    for (const key of this.errors.keys()) if (match(key)) this.errors.delete(key);
    if (this.paper.lastId && match(this.paper.lastId)) delete this.paper.lastId;
    this.publish();
    await this.persist();
  }
}
