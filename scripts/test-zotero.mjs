// Start a second, isolated Zotero instance. This runner never opens a user's library.
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  realpath,
  copyFile,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import assert from "node:assert/strict";

const exe = process.env.ZOTERO_BIN || "/Applications/Zotero.app/Contents/MacOS/zotero";
await access(exe);
const manifest = JSON.parse(await readFile("addon/manifest.json", "utf8"));
const binary = `dist/Lume-${manifest.version}.xpi`;
await access(binary);
const root = await realpath(await mkdtemp(join(tmpdir(), "lume-test-")));
const profile = join(root, "profile"),
  data = join(root, "data"),
  home = join(root, "home"),
  tmp = join(root, "tmp");
const extensions = join(profile, "extensions");
const dir = resolve("test-results/zotero");
const id = "lume-test@lume.example";
for (const p of [extensions, data, home, tmp, dir]) await mkdir(p, { recursive: true });
const sample = join(root, "sample.pdf");
const status = join(root, "status.json");
await copyFile("tests/fixtures/routing.pdf", sample);
const phrases = JSON.parse(await readFile("demo/reading.json", "utf8"));
const options = {
  "extensions.autoDisableScopes": 0,
  "extensions.startupScanScopes": 15,
  "app.update.auto": false,
  "extensions.update.enabled": false,
  "extensions.zotero.firstRun2": false,
  "extensions.zotero.firstRunGuidance": false,
  "extensions.zotero.automaticScraperUpdates": false,
  "extensions.zotero.sync.autoSync": false,
  "extensions.zotero.httpServer.enabled": false,
  "extensions.zotero.useDataDir": true,
  "extensions.zotero.dataDir": data,
  "extensions.zoteroMacWordIntegration.skipInstallation": true,
  "extensions.zoteroOpenOfficeIntegration.skipInstallation": true,
  "extensions.zotero.ZoteroPDFTranslate.enablePopup": true,
  "extensions.zotero.ZoteroPDFTranslate.enableAuto": false,
  "extensions.zotero.ZoteroPDFTranslate.enableComment": true,
  "network.proxy.type": 1,
  "network.proxy.http": "127.0.0.1",
  "network.proxy.http_port": 9,
  "network.proxy.ssl": "127.0.0.1",
  "network.proxy.ssl_port": 9,
  "ui.systemUsesDarkTheme": 0,
  "layout.css.prefers-color-scheme.content-override": 1,
  "intl.locale.requested": "zh-CN",
  "devtools.console.stdout.chrome": true,
};
await writeFile(
  join(profile, "user.js"),
  Object.entries(options)
    .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
    .join("\n"),
);
const updateJSON = await readFile("dist/updates.json", "utf8");
const aiCalls = [];
const server = createServer(async (req, res) => {
  if (req.url === "/updates.json" && req.method === "GET") {
    res.setHeader("content-type", "application/json");
    res.end(updateJSON);
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk.toString();
  const sent = JSON.parse(raw);
  aiCalls.push({ url: req.url, authorized: req.headers.authorization === "Bearer dummy-qa", sent });
  res.setHeader("content-type", "application/json");
  if (aiCalls.length === 3) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "simulated unsupported parameter" }));
    return;
  }
  const content =
    aiCalls.length === 5
      ? JSON.stringify({
          translations: [
            { id: 3, text: "第三句。" },
            { id: 1, text: "第一句。" },
            { id: 2, text: "第二句。" },
          ],
        })
      : aiCalls.length === 6
        ? "清理后的译文。"
        : aiCalls.length === 4
          ? "Use \\(x_i\\) and $$y^2$$."
          : "测试服务已收到选中的句子。";
  res.end(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
    }),
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const bridge = !!process.env.TRANSLATE_XPI;
if (bridge)
  await copyFile(process.env.TRANSLATE_XPI, join(extensions, "zoteropdftranslate@euclpts.com.xpi"));
const hot = process.env.LUME_HOT === "1";
const addonID = manifest.applications.zotero.id;
const installFile = hot ? join(root, "Lume.xpi") : join(extensions, addonID + ".xpi");
const cfg = {
  profile,
  paperTitle: "When to Switch Models: A Controlled Reading Example",
  data,
  root,
  sample,
  status,
  phrases,
  bridge,
  hot,
  addonID,
  update: JSON.parse(updateJSON).addons[addonID].updates[0],
  installFile,
  local: "http://127.0.0.1:" + server.address().port + "/v1",
};

const driver = {
  "manifest.json": strToU8(
    JSON.stringify({
      ...manifest,
      name: "Lume isolated test",
      icons: {},
      applications: { zotero: { ...manifest.applications.zotero, id } },
    }),
  ),
  "bootstrap.js": strToU8(
    "const config = " +
      JSON.stringify(cfg) +
      ";\n" +
      (await readFile("tests/integration/driver.js", "utf8")),
  ),
};
await writeFile(join(extensions, id + ".xpi"), zipSync(driver));
await copyFile(binary, installFile);
async function launch(pass = "main") {
  const p = spawn(
    exe,
    ["-no-remote", "-profile", profile, "-datadir", data, "-ZoteroDebugText", "-headless"],
    {
      env: {
        ...process.env,
        HOME: home,
        TMPDIR: tmp + "/",
        MOZ_HEADLESS: "1",
        MOZ_HEADLESS_WIDTH: "1700",
        MOZ_HEADLESS_HEIGHT: "1100",
        MOZ_NO_REMOTE: "1",
      },
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  for (const s of [p.stdout, p.stderr])
    s.on("data", (chunk) => {
      log += chunk.toString();
    });
  const exit = await new Promise((res, rej) => {
    p.once("error", rej);
    p.once("close", (code, signal) => res({ code, signal }));
  });
  const relevant = log
    .split("\n")
    .filter(
      (l) =>
        /\[Lume\]|lume-|lume_|JS ERROR|JavaScript error|Error running bootstrap/i.test(l) &&
        l.length < 1200,
    );
  await writeFile(join(dir, pass + "-full.log"), log);
  await writeFile(join(dir, pass + "-zotero.log"), relevant.join("\n"));
  const result = JSON.parse(await readFile(status, "utf8").catch(() => "{}"));
  await writeFile(join(dir, pass + ".json"), JSON.stringify(result, null, 2));
  for (const png of result.screenshots || []) await copyFile(join(root, png), join(dir, png));
  console.log(pass, result.success, result.checks, result.error ?? "");
  await rm(status, { force: true });
  assert.equal(exit.code, 0, "The disposable instance did not exit normally");
  assert.equal(
    result.success,
    true,
    "See test-results/zotero/" + pass + ".json and " + pass + "-zotero.log for details",
  );
  if (result.longBook) console.log("100-page fixture:", result.longBook);
}
try {
  if (process.env.LUME_LONG === "1") {
    execFileSync(process.env.PYTHON || "python3", [
      "scripts/long-fixture.py",
      join(root, "long.pdf"),
    ]);
  }
  await launch();
  await launch("restart");
  assert.equal(
    aiCalls.length,
    6,
    "expected connection test, translation, failure, retry, paragraph and source cleanup",
  );
  for (const c of aiCalls) {
    assert.equal(c.url, "/v1/chat/completions");
    assert.equal(c.authorized, true);
    assert.equal(c.sent.messages.length, 2);
    assert.equal(c.sent.model, "qa-model");
    assert.equal(c.sent.reasoning_effort, "high");
    assert.equal(Object.hasOwn(c.sent, "temperature"), false);
  }
  assert.equal(aiCalls[0].sent.messages[1].content, "A small model can help.");
  assert.ok(!JSON.stringify(aiCalls[0].sent).includes(cfg.paperTitle));
  assert.deepEqual(JSON.parse(aiCalls[1].sent.messages[1].content), {
    source: phrases[2][0],
    paperTitle: cfg.paperTitle,
  });
  assert.match(aiCalls[1].sent.messages[0].content, /译为简体中文/);
  assert.deepEqual(JSON.parse(aiCalls[4].sent.messages[1].content), {
    source: phrases
      .slice(9, 12)
      .map(([source], i) => "⟦" + (i + 1) + "⟧" + source)
      .join(" "),
    paperTitle: cfg.paperTitle,
  });
  assert.deepEqual(JSON.parse(aiCalls[5].sent.messages[1].content), {
    source: "A fair comparison starts here.",
    paperTitle: cfg.paperTitle,
  });
  for (const c of aiCalls.slice(2, 4)) {
    assert.match(c.sent.messages[0].content, /译为英文/);
    assert.deepEqual(JSON.parse(c.sent.messages[1].content), {
      source: phrases[5][0],
      paperTitle: cfg.paperTitle,
    });
  }
  console.log(
    "Loopback AI verified: title, high effort, directions, manual retry and no title on connection test. No live provider used.",
  );
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
