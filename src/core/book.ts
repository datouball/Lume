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
  type Target,
  sourceOf,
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
export type Change = {
  focus?: string;
  selection?: string[];
  withinSelection?: boolean;
  origin?: string;
  note?: string;
  changed?: string;
};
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
  title?: () => string | undefined;
}
export class Book {
  paper: Paper;
  options: Options;
  listeners = new Set<(change: Change) => void>();
  pending = new Map<string, { work: Promise<void>; termsKey: string }>();
  errors = new Map<string, string>();
  private failedBatches = new Map<string, string[]>();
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
          lines: this.paper.lines.filter((l) => l.translation || l.sourceOverride),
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
    this.failedBatches.clear();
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
  private rules(text: string, target: Target = "zh-CN") {
    // The glossary maps English sources to Chinese terms, not the reverse.
    return target === "en" ? [] : matched(text, this.paper.terms);
  }
  stale(l: Line) {
    return !l.edited && l.termsKey !== fingerprint(this.rules(sourceOf(l), l.target));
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
  remember(id: string, selection = [id]) {
    if (!this.line(id)) return;
    const last = this.paper.lastSelection;
    if (
      this.paper.lastId === id &&
      last?.length === selection.length &&
      last.every((v, i) => v === selection[i])
    )
      return;
    this.paper.lastId = id;
    this.paper.lastSelection = [...selection];
    void this.persist();
  }
  lastSelection() {
    const { lastSelection, lastId, lines } = this.paper;
    if (Array.isArray(lastSelection)) return lastSelection.filter((id) => this.line(id));
    // Old caches knew only the last focused sentence.
    const id = lastId && this.line(lastId) ? lastId : lines.at(-1)?.id;
    return id ? [id] : [];
  }
  find(p: Passage, subselection = true, target = this.options.settings().target) {
    const key = anchor(p);
    const page = p.position.pageIndex;
    const sameTarget = (l: Line) => (l.target ?? "zh-CN") === target;
    return (
      this.paper.lines.find(
        (l) => sameTarget(l) && l.position.pageIndex === page && anchor(l) === key,
      ) ??
      (subselection
        ? this.paper.lines
            .filter(
              (l) =>
                sameTarget(l) &&
                !l.grouped &&
                (l.position.pageIndex === page ||
                  (l.position.nextPageRects && l.position.pageIndex + 1 === page)) &&
                covers(l, p),
            )
            .sort((a, b) => a.text.length - b.text.length)[0]
        : undefined)
    );
  }
  private withinSelection(p: Passage, ids: readonly string[], target: Target) {
    // Prefer the displayed sentence over a separately cached phrase. A fallback
    // group shares one PDF range, so only trust an unambiguous match.
    const matches = ids
      .map((id) => this.line(id))
      .filter(
        (l): l is Line =>
          !!l &&
          (l.target ?? "zh-CN") === target &&
          (covers(l, p) || (clean(l.text) === clean(p.text) && covers(p, l))),
      );
    return matches.length === 1 ? matches[0] : undefined;
  }
  async select(
    parts: Passage[],
    options: {
      allow?: boolean;
      exact?: boolean;
      focus?: boolean;
      origin?: string;
      context?: readonly string[];
      appendTo?: readonly string[];
    } = {},
  ) {
    if (!this.alive) return [];
    const allow = options.allow ?? true;
    const { target, engine } = this.options.settings();
    // A Book may be shared by multiple readers with different paragraphs open.
    const context = options.context ?? (options.origin ? [] : this.lastSelection());
    const inside =
      !options.appendTo && options.focus !== false && parts.length === 1 && context.length > 1
        ? this.withinSelection(parts[0], context, target)
        : undefined;
    const lines: Line[] = [];
    const needsTranslation = new Set<Line>();
    for (const p of parts) {
      // Manual popup translation still returns exactly the requested text.
      let l =
        inside && (!options.exact || clean(inside.text) === clean(p.text))
          ? inside
          : this.find(p, !options.exact && parts.length === 1, target);
      if (!l && !allow) continue;
      if (!l) {
        l = {
          ...p,
          id: this.options.uid(),
          service: engine,
          target,
          translation: "",
          termsKey: fingerprint(this.rules(p.text, target)),
        };
        this.paper.lines.push(l);
      }
      lines.push(l);
      if (
        allow &&
        clean(l.text) === clean(p.text) &&
        (this.pending.has(l.id) ||
          (!l.edited && (!l.translation || (l !== inside && this.stale(l)))))
      ) {
        needsTranslation.add(l);
      }
    }
    if (!lines.length || (!allow && lines.length !== parts.length)) return [];
    this.paper.lines.sort(order);
    const focus = options.focus === false ? undefined : (inside?.id ?? lines[0].id);
    if (focus) {
      const previous = options.appendTo?.filter((id) => this.line(id)) ?? [];
      const selection = inside
        ? [...context]
        : [...new Set([...previous, ...lines.map((l) => l.id)])];
      this.remember(focus, selection);
      // Announce a new range synchronously. Later completions only update their
      // own rows and cannot bring an older range back into view.
      this.publish({ focus, selection, withinSelection: !!inside, origin: options.origin });
    } else this.publish();
    if (inside && !options.exact && this.failedBatches.has(inside.id)) return lines;
    await this.translateSelection(lines, needsTranslation);
    return lines;
  }
  private async translateSelection(lines: Line[], needs: Set<Line>) {
    if (!needs.size) return;
    if (lines.length > 1 && this.options.settings().engine.startsWith("ai:")) {
      // Send the complete selection once, but never overwrite cached/manual rows.
      await this.request(lines, needs, false);
    } else {
      await Promise.all([...needs].map((l) => this.translate(l, false)));
    }
  }
  async translate(l: Line, syncNotes = true) {
    await this.request([l], new Set([l]), syncNotes);
  }
  private async request(lines: Line[], needs: Set<Line>, syncNotes: boolean) {
    if (!this.alive) return;
    const { queue, provider, settings } = this.options;
    const { engine: service, profiles } = settings();
    const profile = profiles.find((p) => p.id === service);
    const target = lines[0].target ?? "zh-CN";
    const batch = lines.length > 1;
    const sources = lines.map(sourceOf);
    const termsByLine = sources.map((text) => this.rules(text, target));
    const terms = [...new Set(termsByLine.flat())];
    const waiting = new Set<Promise<void>>();
    const jobs: { line: Line; index: number; termsKey: string }[] = [];
    for (const line of needs) {
      if (this.line(line.id) !== line) continue;
      const active = this.pending.get(line.id);
      if (active) waiting.add(active.work);
      else {
        const index = lines.indexOf(line);
        jobs.push({ line, index, termsKey: fingerprint(termsByLine[index]) });
        this.failedBatches.delete(line.id);
        this.errors.delete(line.id);
      }
    }
    if (!jobs.length) {
      await Promise.all(waiting);
      return;
    }
    const source = sources.join(target === "en" ? "" : " ");
    const cached =
      !batch &&
      !syncNotes &&
      this.paper.lines.find(
        (other) =>
          other !== lines[0] &&
          !other.edited &&
          other.translation &&
          !other.warning &&
          sourceOf(other) === source &&
          (other.target ?? "zh-CN") === target &&
          other.service === service &&
          other.termsKey === jobs[0].termsKey,
      );
    const valid = (l: Line) =>
      this.alive && this.pending.get(l.id)?.work === work && this.line(l.id) === l;
    const work: Promise<void> = Promise.resolve()
      .then(async () => {
        const needed = () => jobs.some(({ line }) => valid(line));
        if (!needed()) return;
        const result = cached
          ? { translation: cached.translation }
          : await queue.run(
              {
                source,
                ...(batch && { segments: sources }),
                terms,
                service,
                profile,
                target,
                ...(profile && { paperTitle: this.options.title?.() }),
              },
              provider,
              () =>
                needed() &&
                (!profile || settings().profiles.includes(profile)) &&
                lines.every((l, i) => this.line(l.id) === l && sourceOf(l) === sources[i]),
            );
        const results = batch ? result.parts : [result];
        if (
          !results ||
          results.length !== lines.length ||
          results.some((r) => !r?.translation?.trim())
        )
          throw new Notice("AI 返回的译文不完整，请重试整段。");
        const updated = jobs.filter(({ line }) => valid(line));
        if (!updated.length) return;
        for (const { line, index, termsKey } of updated) {
          const { translation, warning } = results[index];
          Object.assign(line, { translation, warning, service, termsKey, edited: false });
        }
        await this.persist();
        for (const { line } of updated) {
          if (valid(line) && !line.warning && (syncNotes || this.waitingNotes.size))
            await this.sync(line.id, syncNotes);
        }
      })
      .catch((e) => {
        const ids = lines.map((l) => l.id);
        for (const { line } of jobs)
          if (valid(line)) {
            this.errors.set(line.id, message(e));
            if (batch) this.failedBatches.set(line.id, ids);
          }
      })
      .finally(() => {
        for (const { line } of jobs)
          if (this.pending.get(line.id)?.work === work) this.pending.delete(line.id);
        this.publish(batch ? {} : { changed: lines[0].id });
      });
    for (const { line, termsKey } of jobs) this.pending.set(line.id, { work, termsKey });
    this.publish(batch ? {} : { changed: lines[0].id });
    await Promise.all([work, ...waiting]);
  }
  async retry(l: Line) {
    const ids = this.failedBatches.get(l.id);
    if (!ids) return this.translate(l);
    const lines = ids.map((id) => this.line(id)).filter((line): line is Line => !!line);
    const failed = new Set(
      lines.filter((row) => this.failedBatches.get(row.id) === ids && !row.edited),
    );
    if (failed.size) await this.translateSelection(lines, failed);
  }
  private updateSource(l: Line, text: string) {
    if (this.line(l.id) !== l) throw new Notice("这条译文已移除。");
    const source = clean(text);
    if (!source || source.length > 12000) throw new Notice("原文不能为空或超过 12,000 个字符。");
    if (source === sourceOf(l)) return;
    this.pending.delete(l.id);
    this.errors.delete(l.id);
    this.failedBatches.delete(l.id);
    l.sourceOverride = source === l.text ? undefined : source;
    if (l.translation) l.warning = "原文已修改，当前仍为旧译文。";
  }
  async retranslate(l: Line, text: string) {
    this.updateSource(l, text);
    void this.persist();
    await this.translate(l);
  }
  async edit(l: Line, translation: string, text = sourceOf(l)) {
    if (!translation.trim() || translation.length > 32000)
      throw new Notice("译文不能为空或超过 32,000 字符。");
    const sourceOnly = clean(text) !== sourceOf(l) && translation.trim() === l.translation;
    this.updateSource(l, text);
    if (sourceOnly) {
      this.publish({ changed: l.id });
      await this.persist();
      return;
    }
    this.pending.delete(l.id);
    this.errors.delete(l.id);
    this.failedBatches.delete(l.id);
    Object.assign(l, {
      translation: translation.trim(),
      edited: true,
      warning: undefined,
      termsKey: fingerprint(this.rules(sourceOf(l), l.target)),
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
      if (l && job.termsKey !== fingerprint(this.rules(sourceOf(l), l.target))) {
        this.pending.delete(id);
        if (!l.translation) this.errors.set(id, "术语规则已修改，请按新规则重试。");
      }
    }
    this.publish();
    void this.persist();
  }
  async refreshTerms() {
    // User-requested glossary changes only update local, unedited translations.
    const groups: Line[][] = [];
    let size = 0;
    for (const l of this.affected) {
      const n = sourceOf(l).length + 1;
      if (!groups.length || groups.at(-1)!.length >= 40 || size + n > 12000) {
        groups.push([]);
        size = 0;
      }
      groups.at(-1)!.push(l);
      size += n;
    }
    await Promise.all(groups.map((group) => this.translateSelection(group, new Set(group))));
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
    for (const key of this.failedBatches.keys()) if (match(key)) this.failedBatches.delete(key);
    this.paper.lastSelection = this.lastSelection().filter((v) => !match(v));
    if (this.paper.lastId && match(this.paper.lastId))
      this.paper.lastId = this.paper.lastSelection[0];
    this.publish();
    await this.persist();
  }
}
