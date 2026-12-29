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

test("current selection survives a late first result, background highlights, and reopening", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = fixture(async (r) => {
    if (r.source === "Earlier.") await wait;
    return { translation: "译" + r.source };
  });
  const shown: string[][] = [];
  f.book.watch(({ selection }) => {
    if (selection) shown.push(selection);
  });
  const old = f.book.select([passage("Earlier.")]);
  const first = passage("Later.", 1);
  const second = passage("Also later.", 1, 80);
  const next = f.book.select([first, second]);
  const ids = f.book.lastSelection();
  assert.equal(ids.length, 2);
  assert.equal(f.book.line(ids[0])?.text, first.text);
  f.notes.set("other", "");
  const background = f.book.attach("other", "Another.", [passage("Another.", 2)]);
  finish();
  await Promise.all([old, next, background]);
  assert.deepEqual(shown, [["1"], ids]);
  assert.equal(f.book.paper.lines.length, 4);
  assert.deepEqual(f.create().lastSelection(), ids);
  await f.book.select([second]);
  await f.book.flush();
  assert.deepEqual(f.create().lastSelection(), ids);
  assert.equal(f.create().paper.lastId, ids[1]);
  await f.book.select([first, second]);
  await f.book.flush();
  assert.deepEqual(f.create().lastSelection(), ids);
  await f.book.remove(ids[0]);
  assert.deepEqual(f.create().lastSelection(), [ids[1]]);
  await f.book.remove(ids[1]);
  assert.deepEqual(f.create().lastSelection(), []);
  assert.equal(f.book.paper.lines.length, 2);
});

test("reselecting within a paragraph keeps reader-local context and popup scope", async () => {
  const { book, calls } = fixture();
  const a = passage("First.");
  const b = passage("Second sentence.", 0, 60);
  const c = passage("Third.", 0, 180);
  const phrase = passage("sentence", 0, 95);
  await book.select([phrase], { exact: true });
  const lines = await book.select([a, b, c]);
  const context = lines.map((l) => l.id);
  await book.select([passage(b.text, 1)], { origin: "other" });
  const options = { origin: "reader", context };
  const events: string[] = [];
  book.watch(({ focus, withinSelection, origin }) => {
    if (focus && withinSelection && origin === options.origin) events.push(focus);
  });
  assert.deepEqual(await book.select([phrase], { ...options, allow: false }), [lines[1]]);
  assert.deepEqual(await book.select([b], { ...options, exact: true }), [lines[1]]);
  assert.deepEqual(
    (await book.select([phrase], { ...options, exact: true })).map((l) => l.text),
    [phrase.text],
  );
  await book.select([c], options);
  assert.deepEqual(events, [context[1], context[1], context[1], context[2]]);
  assert.deepEqual(book.lastSelection(), context);
  assert.equal(calls.length, 4);
  await book.select([passage(b.text, 1)], options);
  assert.equal(book.lastSelection().length, 1);
  assert.equal(book.line(book.paper.lastId!)?.position.pageIndex, 1);
});

test("shared paragraph coordinates support unambiguous sentence focus only", async () => {
  const { book, calls } = fixture();
  const outer = passage("Same. Middle. Same.");
  const lines = await book.select(
    ["Same.", "Middle.", "Same."].map((text, part) => ({
      ...outer,
      text,
      part,
      grouped: true,
    })),
  );
  const before = calls.length;
  await book.select([passage("Middle.", 0, 40)]);
  assert.equal(book.paper.lastId, lines[1].id);
  assert.deepEqual(
    book.lastSelection(),
    lines.map((l) => l.id),
  );
  assert.equal(calls.length, before);
  await book.select([passage("Same.")], { allow: false });
  assert.equal(book.paper.lastId, lines[1].id);
});

test("legacy cache opens its focused sentence and does not expose a partial paused selection", async () => {
  const f = fixture();
  const a = passage("One."),
    b = passage("Two.", 2);
  const [first] = await f.book.select([a, b]);
  const legacy = f.db.get("doc")!;
  delete legacy.lastSelection;
  for (const l of legacy.lines) delete l.target;
  const restored = f.create();
  assert.deepEqual(restored.lastSelection(), [first.id]);
  await restored.select([b, passage("Uncached.", 3)], { allow: false });
  assert.deepEqual(restored.lastSelection(), [first.id]);
  await restored.select([a, b]);
  assert.equal(f.calls.length, 2);
});

test("direction is part of translation identity and original Chinese glossary rules cannot leak into English results", async () => {
  const f = fixture(async (request) => {
    if (request.target === "en") {
      assert.equal(request.terms.length, 0);
      return { translation: "English." };
    }
    assert.equal(request.terms.length, 1);
    return { translation: "译文。" };
  });
  const sentence = passage("Router.");
  f.book.setTerm(term("router", "路由器", false));
  const [zh] = await f.book.select([sentence]);
  f.settings.target = "en";
  const [en] = await f.book.select([sentence]);
  assert.notEqual(zh.id, en.id);
  assert.equal(en.translation, "English.");
  f.settings.target = "zh-CN";
  const [again] = await f.book.select([sentence]);
  assert.equal(again, zh);
  assert.equal(f.calls.length, 2);
  await f.book.translate(en);
  assert.equal(en.translation, "English.");
});

test("paper title is read only for AI requests, refreshed on retry and never stored in paper snapshots", async () => {
  const titles: (string | undefined)[] = [];
  const f = fixture(async (request) => {
    titles.push(request.paperTitle);
    return { translation: "测试结果" };
  });
  let reads = 0,
    title = "Paper A";
  f.book.options.title = () => {
    reads++;
    return title;
  };
  const [line] = await f.book.select([passage("Text.")]);
  assert.equal(reads, 0);
  f.settings.engine = "ai:one";
  f.settings.profiles = [
    {
      id: "ai:one",
      base: "http://localhost:3000",
      name: "Mock",
      model: "q",
      temperature: 0.2,
      seconds: 30,
    },
  ];
  await f.book.translate(line);
  title = "Paper B";
  await f.book.translate(line);
  assert.deepEqual(titles, [undefined, "Paper A", "Paper B"]);
  assert.doesNotMatch(JSON.stringify(f.db.get("doc")), /Paper A|Paper B/);
});

function aiFixture(provider: Provider) {
  const f = fixture(provider);
  f.settings.engine = "ai:mock";
  f.settings.profiles = [
    {
      id: "ai:mock",
      base: "http://localhost:3000",
      name: "mock",
      model: "mock",
      temperature: 0,
      seconds: 30,
    },
  ];
  return f;
}
test("one AI request covers the selected paragraph; popup and annotation join it", async () => {
  const parts = [passage("First."), passage("Next.", 0, 60), passage("Last.", 0, 120)];
  const f = aiFixture(async (request) => {
    assert.deepEqual(
      request.segments,
      parts.map((p) => p.text),
    );
    return {
      translation: "甲\n乙\n丙",
      parts: ["甲", "乙", "丙"].map((translation) => ({ translation })),
    };
  });
  f.notes.set("m", "");
  const [rows, popup] = await Promise.all([
    f.book.select(parts),
    f.book.select(parts, { exact: true }),
    f.book.attach("m", "First. Next. Last.", parts),
  ]);
  assert.deepEqual(f.calls, ["First. Next. Last."]);
  assert.equal(f.notes.get("m"), "甲\n乙\n丙");
  assert.deepEqual(rows, popup);
  assert.deepEqual(
    rows.map((l) => l.translation),
    ["甲", "乙", "丙"],
  );
  await f.book.select([parts[1]]);
  assert.equal(f.book.lastSelection().length, 3);
  assert.equal(f.calls.length, 1);
});

test("a partial AI failure does not write fragments or retry automatically; retry keeps paragraph context", async () => {
  let count = 0;
  const f = aiFixture(async () => ({
    translation: "甲",
    parts: (++count === 1 ? ["甲"] : ["甲", "乙"]).map((translation) => ({ translation })),
  }));
  const rows = await f.book.select([passage("First."), passage("Other.", 0, 100)]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.book.errors.size, 2);
  assert.ok(rows.every((l) => !l.translation));
  await f.book.retry(rows[0]);
  assert.deepEqual(f.calls, ["First. Other.", "First. Other."]);
  assert.deepEqual(
    rows.map((l) => l.translation),
    ["甲", "乙"],
  );
  assert.equal(f.book.errors.size, 0);
});
test("AI gets the whole selected passage with cleaned text and protects cached and in-flight manual edits", async () => {
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = aiFixture(async (request) => {
    if (!request.segments) return { translation: "原译" };
    await ready;
    return {
      translation: "甲\n乙\n丙",
      parts: ["甲", "乙", "丙"].map((translation) => ({ translation })),
    };
  });
  const a = passage("WATERMARK First."),
    b = passage("Next.", 0, 130),
    c = passage("Last.", 0, 175);
  const [first] = await f.book.select([a]);
  await f.book.edit(first, "已修订", "First.");
  const job = f.book.select([a, b, c]);
  await new Promise((resolve) => setImmediate(resolve));
  await f.book.edit(f.book.paper.lines[1], "保留新修订");
  finish();
  const rows = await job;
  assert.deepEqual(f.calls, [a.text, "First. Next. Last."]);
  assert.deepEqual(
    rows.map((l) => l.translation),
    ["已修订", "保留新修订", "丙"],
  );
});

test("append retains selection order across pages, drops duplicates and reopens", async () => {
  const f = fixture();
  const a = passage("First.", 1),
    b = passage("Second.", 0),
    c = passage("Third.", 1, 160);
  const [first] = await f.book.select([a]);
  const before = f.book.lastSelection();
  const [second] = await f.book.select([b]);
  await f.book.select([b], { appendTo: before, exact: true });
  const [third] = await f.book.select([c], { appendTo: f.book.lastSelection(), exact: true });
  await f.book.select([c], { appendTo: f.book.lastSelection(), exact: true });
  await f.book.flush();
  assert.deepEqual(f.create().lastSelection(), [first.id, second.id, third.id]);
  assert.deepEqual(f.book.paper.lines, [second, first, third]);
  assert.equal(f.calls.length, 3);
});

test("cleaning source preserves PDF identity and old translation on failure, and persists for retry", async () => {
  const p = passage("A WATERMARK router.");
  let fail = false;
  const f = fixture(async (r) => {
    if (fail) throw Error("network");
    return { translation: r.source + "译" };
  });
  const [line] = await f.book.select([p]);
  await f.book.save(line);
  await f.book.edit(line, line.translation, "A router.");
  assert.deepEqual(f.calls, [p.text]);
  assert.equal(line.text, p.text);
  assert.equal(f.book.paper.links[0].source, p.text);
  const restored = f.create();
  const row = restored.find(p)!;
  assert.equal(row.sourceOverride, "A router.");
  fail = true;
  await restored.retranslate(row, "New router.");
  assert.equal(row.translation, p.text + "译");
  assert.ok(restored.errors.has(row.id));
  assert.equal(restored.find(p), row);
  fail = false;
  await restored.translate(row);
  assert.equal(row.translation, "New router.译");
  assert.deepEqual(f.calls, [p.text, "New router.", "New router."]);
  assert.equal(f.notes.get("k1"), row.translation);
  await assert.rejects(restored.retranslate(row, "  "), /原文/);
});
