import assert from "node:assert/strict";
import test from "node:test";
import { Book, updatedComment } from "../src/core/book.ts";
import { blank, defaults, type Paper, type Passage, type Provider } from "../src/core/model.ts";
import { Queue } from "../src/core/services.ts";
import { term } from "../src/core/terms.ts";

const passage = (text: string, page = 0, x = 10): Passage => ({
  text,
  position: { pageIndex: page, rects: [[x, 10, x + text.length * 5, 20]] },
  pageLabel: String(page + 1),
  sortIndex: `${String(page).padStart(5, "0")}|${String(x).padStart(6, "0")}|00100`,
});

function fixture(provider?: Provider) {
  let id = 0,
    active = 0,
    max = 0,
    allow = true;
  const settings = defaults();
  const db = new Map<string, Paper>();
  const notes = new Map<string, string>();
  const calls: string[] = [];
  const create = (key = "doc") =>
    new Book({
      key,
      paper: structuredClone(db.get(key) ?? blank()),
      uid: () => String(++id),
      queue: new Queue(),
      settings: () => settings,
      provider: async (request) => {
        calls.push(request.source);
        active++;
        max = Math.max(max, active);
        try {
          return provider ? await provider(request) : { translation: "译" + request.source };
        } finally {
          active--;
        }
      },
      notes: {
        async create(_l, comment) {
          const key = "k" + id;
          notes.set(key, comment);
          return key;
        },
        async replace(link, next) {
          if (!notes.has(link.key)) return "missing";
          const val = updatedComment(notes.get(link.key)!, link.written, next);
          if (val === null) return "changed";
          notes.set(link.key, val);
          return "updated";
        },
      },
      store: {
        async save(k, p) {
          db.set(k, p);
        },
        async load(k) {
          return db.get(k) ?? blank();
        },
      },
      allowNotes: () => allow,
    });
  return {
    create,
    book: create(),
    calls,
    db,
    settings,
    notes,
    concurrency: () => max,
    block: () => {
      allow = false;
    },
  };
}

test("reverse reading order, in-flight join and per-document cache", async () => {
  const f = fixture();
  const a = passage("Routing matters."),
    b = passage("A different sentence.", 1);
  await Promise.all([f.book.select([b]), f.book.select([a]), f.book.select([a])]);
  assert.deepEqual(f.calls, [b.text, a.text]);
  assert.equal(f.concurrency(), 1);
  assert.deepEqual(
    f.book.paper.lines.map((l) => l.text),
    [a.text, b.text],
  );
  assert.equal(f.notes.size, 0);
  await f.book.close();
  const again = f.create();
  await again.select([a]);
  assert.equal(f.calls.length, 2);
  const second = f.create("other");
  await second.select([a]);
  assert.equal(f.calls.length, 3);
});

test("a selected term locates its containing sentence, not a different occurrence", async () => {
  const { book, calls } = fixture();
  const p = passage("The inference cost is lower.");
  const [line] = await book.select([p]);
  const [found] = await book.select([passage("cost", 0, 80)]);
  assert.equal(line.id, found.id);
  const [second] = await book.select([passage(p.text, 1)]);
  assert.notEqual(second.id, line.id);
  assert.equal(calls.length, 1);
  assert.equal(book.paper.lines.length, 2);
});
test("no opt-in means no network, even for a glossary change", async () => {
  const { book, calls } = fixture();
  const p = passage("Model routing.");
  await book.select([p], { allow: false });
  assert.equal(calls.length, 0);
  await book.select([p]);
  book.setTerm(term("model", "模型", false));
  await book.select([p], { allow: false });
  assert.equal(calls.length, 1);
});
test("manual revisions beat late results and a cleared cache stays empty", async () => {
  let resolve!: () => void;
  const wait = new Promise<void>((r) => {
    resolve = r;
  });
  const f = fixture(async () => {
    await wait;
    return { translation: "late" };
  });
  const job = f.book.select([passage("A sentence.")]);
  await new Promise((r) => setTimeout(r, 5));
  await f.book.edit(f.book.paper.lines[0], "修改");
  resolve();
  await job;
  assert.equal(f.book.paper.lines[0].translation, "修改");
  const other = f.book.select([passage("Another passage.")]);
  await f.book.remove();
  await other;
  assert.deepEqual(f.create().paper.lines, []);
});
test("a failed request never replaces an existing translation", async () => {
  let ok = true;
  const f = fixture(async () => {
    if (!ok) throw new Error("secret raw payload");
    return { translation: "译文" };
  });
  const [l] = await f.book.select([passage("Input.")]);
  ok = false;
  await f.book.translate(l);
  assert.equal(l.translation, "译文");
  assert.ok(!f.book.errors.get(l.id)?.includes("secret"));
});
test("term invalidation is selective and leaves edited lines and annotations untouched", async () => {
  const f = fixture(async (r) => ({ translation: r.terms[0]?.target ?? "旧" }));
  const [a, b, c] = await f.book.select([
    passage("Harness."),
    passage("Policy."),
    passage("Another harness.", 1),
  ]);
  await f.book.edit(c, "手工");
  await f.book.save(a);
  f.book.setTerm(term("Harness", "运行框架", false));
  assert.deepEqual(f.book.affected, [a]);
  await f.book.refreshTerms();
  assert.equal(a.translation, "运行框架");
  assert.equal(b.translation, "旧");
  assert.equal(c.translation, "手工");
  assert.deepEqual([...f.notes.values()], ["旧"]);
  assert.equal(f.create("other").paper.terms.length, 0);
  assert.equal(f.calls.length, 4);
});
test("new multi-sentence highlight is one linked comment; retain the reader's notes", async () => {
  const f = fixture();
  const a = passage("First."),
    b = passage("Second.", 0, 80);
  f.notes.set("AB", "");
  await Promise.all([f.book.select([a, b]), f.book.attach("AB", "First. Second.", [a, b])]);
  assert.equal(f.notes.get("AB"), "译First.\n译Second.");
  assert.equal(f.calls.length, 2);
  f.notes.set("AB", f.notes.get("AB") + "\n\n我的想法\n123");
  const reopened = f.create();
  await reopened.edit(reopened.paper.lines[0], "第一句");
  assert.equal(f.notes.get("AB"), "第一句\n译Second.\n\n我的想法\n123");
  f.notes.set("AB", "我自己写的");
  await reopened.edit(reopened.paper.lines[0], "又改一次");
  assert.equal(f.notes.get("AB"), "我自己写的");
});
test("existing comments, disabled auto-save and competing plugins are respected", async () => {
  const f = fixture(),
    p = passage("Policy.");
  f.notes.set("A", "我写的");
  await f.book.attach("A", p.text, [p]);
  assert.equal(f.notes.get("A"), "我写的");
  f.block();
  await f.book.attach("B", "No.", [passage("No.")]);
  assert.equal(f.calls.length, 1);
  await assert.rejects(f.book.save(f.book.paper.lines[0]), /原插件/);
  const g = fixture();
  g.settings.autoComment = false;
  await g.book.attach("B", p.text, [p]);
  assert.equal(g.calls.length, 0);
});
test("save and remove never duplicate or delete native notes", async () => {
  const f = fixture();
  const [line] = await f.book.select([passage("Hello.")]);
  await Promise.all([f.book.save(line), f.book.save(line)]);
  await assert.rejects(f.book.save(line), /已经保存/);
  assert.equal(f.notes.size, 1);
  await f.book.remove();
  assert.equal(f.book.paper.lines.length, 0);
  assert.equal(f.notes.size, 1);
});
test("decline automatic writes for unverified results", async () => {
  const f = fixture(async () => ({ translation: "未检查", warning: "核对" }));
  const [l] = await f.book.select([passage("Input.")]);
  await assert.rejects(f.book.save(l), /核对/);
  await f.book.edit(l, "已检查");
  await f.book.save(l);
  assert.equal(f.notes.size, 1);
});
test("SQL failures are visible and recovery is possible", async () => {
  const f = fixture();
  const save = f.book.options.store.save;
  f.book.options.store.save = async () => {
    throw new Error("disk full");
  };
  const [l] = await f.book.select([passage("A.")]);
  assert.equal(f.book.storageError, true);
  f.book.options.store.save = save;
  await f.book.edit(l, "甲");
  assert.equal(f.book.storageError, false);
});

test("retry after a partial failure only fills an empty native comment once", async () => {
  let fails = true;
  const f = fixture(async (r) => {
    if (r.source === "After." && fails) throw new Error("temporary error");
    return { translation: "译" + r.source };
  });
  const a = passage("Before."),
    b = passage("After.", 0, 90);
  f.notes.set("new", "");
  await f.book.attach("new", "Before. After.", [a, b]);
  assert.equal(f.notes.get("new"), "");
  assert.equal(f.book.paper.links.length, 0);
  fails = false;
  await f.book.select([b]);
  assert.equal(f.notes.get("new"), "译Before.\n译After.");
  assert.equal(f.book.paper.links.length, 1);
  assert.equal(f.calls.length, 3);
});
test("a late translation cannot replace the reader's comment, a deletion or a cleared link", async () => {
  for (const mode of ["comment", "delete", "remove", "pause", "close"]) {
    const f = fixture(async () => ({ translation: "待校对", warning: "核对术语" }));
    const p = passage("Review.");
    f.notes.set("native", "");
    await f.book.attach("native", p.text, [p]);
    const [l] = f.book.paper.lines;
    assert.equal(f.notes.get("native"), "");
    if (mode === "comment") f.notes.set("native", "写在重试之前的笔记");
    else if (mode === "delete") f.book.forgetLink("native");
    else if (mode === "remove") {
      await f.book.remove();
      await f.book.select([p]);
    } else if (mode === "pause") f.settings.autoComment = false;
    else if (mode === "close") await f.book.close();
    await f.book.edit(f.book.paper.lines[0], "修订版");
    assert.equal(f.notes.get("native"), mode === "comment" ? "写在重试之前的笔记" : "");
    assert.equal(f.book.isSaved(l.id), false);
  }
});
test("a glossary change while translating releases only affected jobs and cannot leave a skeleton", async () => {
  let complete!: () => void;
  const wait = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const f = fixture(async (r) => {
    await wait;
    return { translation: r.terms[0]?.target ?? "原译" };
  });
  const work = f.book.select([passage("Policy."), passage("Routing.", 1)]);
  await new Promise((r) => setImmediate(r));
  f.book.setTerm(term("Policy", "策略", false));
  const [changed, unchanged] = f.book.paper.lines;
  assert.ok(f.book.errors.has(changed.id));
  assert.ok(f.book.pending.has(unchanged.id));
  assert.equal(f.book.pending.has(changed.id), false);
  const refresh = f.book.refreshTerms();
  complete();
  await Promise.all([work, refresh]);
  assert.equal(changed.translation, "策略");
  assert.equal(unchanged.translation, "原译");
  assert.equal(f.book.errors.size, 0);
  assert.equal(f.book.pending.size, 0);
  assert.equal(f.concurrency(), 1);
});
test("no queued translation starts for a closed reader", async () => {
  const f = fixture();
  const work = f.book.select([passage("First."), passage("Next.", 1)]);
  await f.book.close();
  await work;
  assert.equal(f.calls.length, 0);
});

test("removing an AI profile cancels unsent work without sending it to a fallback service", async () => {
  const f = fixture();
  f.settings.engine = "ai:local";
  f.settings.profiles = [
    {
      id: f.settings.engine,
      name: "local",
      base: "http://127.0.0.1:11434/v1",
      model: "model",
      temperature: 0,
      seconds: 10,
    },
  ];
  const job = f.book.select([passage("Sensitive example.")]);
  f.settings.profiles = [];
  f.settings.engine = "bing";
  const [line] = await job;
  assert.equal(f.calls.length, 0);
  assert.match(f.book.errors.get(line.id)!, /取消/);
});
