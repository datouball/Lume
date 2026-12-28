import test from "node:test";
import assert from "node:assert/strict";
import {
  aiTranslate,
  endpoint,
  freeTranslate,
  Queue,
  validateProfile,
} from "../src/core/services.ts";
import { LUME_ID, type Request, type Profile } from "../src/core/model.ts";
import { term } from "../src/core/terms.ts";

const p: Profile = {
  id: "ai:QA",
  base: "http://127.0.0.1:11434/v1",
  name: "example",
  model: "fixture",
  temperature: 0.2,
  seconds: 12,
};
const input: Request = {
  service: p.id,
  profile: p,
  source: "Reduce inference cost.",
  terms: [term("inference cost", "推理成本", false)],
};
test("accept loopback and HTTPS, normalize base paths once", () => {
  assert.equal(endpoint("https://example.com"), "https://example.com/v1/chat/completions");
  assert.equal(
    endpoint("https://example.org/compat/chat/completions/"),
    "https://example.org/compat/chat/completions",
  );
  assert.equal(endpoint("http://localhost:8888/v1/"), "http://localhost:8888/v1/chat/completions");
  assert.equal(endpoint("http://[::1]:1111"), "http://[::1]:1111/v1/chat/completions");
  for (const url of [
    "http://localhost.example.com/v1",
    "https://me:pass@example.org",
    "https://example.org?secret=123",
    "data:invalid",
    "file:///secret",
    "invalid",
  ])
    assert.throws(() => endpoint(url));
});
test("strict settings whitelist excludes secrets in saved configuration", () => {
  assert.deepEqual(validateProfile({ ...p, ...{ secret: "test-only" } }), p);
  assert.throws(() => validateProfile({ ...p, seconds: 0 }));
  assert.throws(() => validateProfile({ ...p, temperature: NaN }));
  assert.throws(() => validateProfile({ ...p, model: " " }));
});
test("non-streaming requests contain one sentence and relevant terms only", async () => {
  let sent = 0;
  const response = await aiTranslate(
    input,
    "test-only",
    async (url, options) => {
      sent++;
      assert.equal(url, endpoint(p.base));
      assert.equal(options?.method, "POST");
      assert.equal(options?.credentials, "omit");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-only");
      const body = JSON.parse(String(options?.body));
      assert.equal(body.messages.length, 2);
      assert.equal(body.messages[1].content, input.source);
      assert.match(body.messages[0].content, /推理成本/);
      assert.equal(body.stream, false);
      return Response.json({ choices: [{ message: { content: "降低推理成本。" } }] });
    },
    new AbortController(),
  );
  assert.equal(sent, 1);
  assert.equal(response.translation, "降低推理成本。");
  assert.equal(response.warning, undefined);
});
test("model omissions are flagged; raw server errors are never forwarded", async () => {
  const missed = await aiTranslate(
    input,
    "",
    async () => Response.json({ choices: [{ message: { content: "降低成本。" } }] }),
    new AbortController(),
  );
  assert.match(missed.warning!, /inference cost/);
  for (const code of [401, 403, 429, 500]) {
    await assert.rejects(
      aiTranslate(
        input,
        "",
        async () => new Response("private raw error", { status: code }),
        new AbortController(),
      ),
      (e) => e instanceof Error && !e.message.includes("private"),
    );
  }
  await assert.rejects(
    aiTranslate(input, "", async () => Response.json({ choices: [] }), new AbortController()),
    /没有返回/,
  );
  await assert.rejects(
    aiTranslate(
      input,
      "",
      async () => Response.json({ choices: [{ finish_reason: "length" }] }),
      new AbortController(),
    ),
    /截断/,
  );
});
test("provider IDs and exact arguments match the Translate for Zotero public API", async () => {
  for (const service of ["google", "googleapi", "bing", "cnki"] as const) {
    const output = await freeTranslate(
      { ...input, service, profile: undefined },
      async (raw, options) => {
        assert.deepEqual(options, { pluginID: LUME_ID, service, langfrom: "en", langto: "zh-CN" });
        assert.ok(!raw.includes("inference cost"));
        return { status: "success", result: raw.replace("Reduce ", "降低").replace(".", "。") };
      },
    );
    assert.equal(output.translation, "降低推理成本。");
  }
});
test("no fallback, timeout, empty result and no partial CNKI translation", async () => {
  const req: Request = { ...input, service: "cnki", profile: undefined };
  let count = 0;
  await assert.rejects(freeTranslate(req), /启用/);
  await assert.rejects(
    freeTranslate(req, async () => {
      count++;
      return { status: "fail", result: "error" };
    }),
    /未成功/,
  );
  assert.equal(count, 1);
  await assert.rejects(
    freeTranslate(req, async () => ({ status: "success", result: "" })),
    /没有返回/,
  );
  await assert.rejects(
    freeTranslate(req, () => new Promise(() => {}), 10),
    /超时/,
  );
  await assert.rejects(
    freeTranslate({ ...req, source: "a".repeat(801) }, async () => {
      throw Error();
    }),
    /800/,
  );
});
test("a failing job releases the queue, equal work joins and different profiles don't", async () => {
  const q = new Queue();
  let count = 0;
  const provider = async () => {
    count++;
    if (count === 1) throw Error("failed");
    return { translation: "你好" };
  };
  const a = q.run(input, provider);
  const b = q.run(input, provider);
  assert.equal(a, b);
  const c = q.run({ ...input, profile: { ...p, model: "different" } }, provider);
  await assert.rejects(a);
  assert.equal((await c).translation, "你好");
  assert.equal(count, 2);
});

test("closing one reader cannot cancel a queued sentence still needed by another", async () => {
  const queue = new Queue();
  let first = true,
    calls = 0;
  const provider = async () => {
    calls++;
    return { translation: "共有结果" };
  };
  const one = queue.run(input, provider, () => first);
  const two = queue.run(input, provider, () => true);
  first = false;
  assert.equal((await two).translation, "共有结果");
  assert.equal(await one, await two);
  assert.equal(calls, 1);
  await assert.rejects(
    queue.run(input, provider, () => false),
    /取消/,
  );
  assert.equal(calls, 1);
});
