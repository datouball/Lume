import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import { strFromU8, unzipSync } from "fflate";

const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const pkg = await json("package.json");
const lock = await json("package-lock.json");
const template = await json("addon/manifest.json");
assert.equal(pkg.version, template.version);
assert.equal(pkg.version, lock.version);
assert.equal(pkg.version, lock.packages[""].version);
assert.deepEqual(pkg.devDependencies, lock.packages[""].devDependencies);
assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
assert.equal(pkg.dependencies, undefined, "Lume should not need a runtime installation");
const name = "Lume-" + pkg.version + ".xpi";
const binary = await readFile("dist/" + name);
assert.ok(
  binary.length > 1024 && binary.length < 5 * 1024 * 1024,
  "XPI exceeds size budget or is empty",
);
const hash = createHash("sha256").update(binary).digest("hex");
assert.equal(await readFile("dist/" + name + ".sha256", "utf8"), hash + "  " + name + "\n");
const files = unzipSync(binary);
assert.deepEqual(Object.keys(files).sort(), ["bootstrap.js", "icon.svg", "manifest.json"]);
assert.ok(Buffer.from(files["icon.svg"]).equals(await readFile("addon/icon.svg")));
const manifest = JSON.parse(strFromU8(files["manifest.json"]));
const app = manifest.applications.zotero;
const repo = process.env.LUME_RELEASE_REPO ?? "datouball/Lume";
assert.equal(template.homepage_url, "https://github.com/datouball/Lume");
assert.equal(
  template.applications.zotero.update_url,
  template.homepage_url + "/releases/latest/download/updates.json",
);
const home = "https://github.com/" + repo;
template.homepage_url = home;
template.applications.zotero.update_url = home + "/releases/latest/download/updates.json";
const metadata = await json("dist/updates.json");
assert.deepEqual(metadata, {
  addons: {
    [app.id]: {
      updates: [
        {
          version: pkg.version,
          update_link: home + "/releases/download/v" + pkg.version + "/" + name,
          update_hash: "sha256:" + hash,
          applications: {
            zotero: {
              strict_min_version: app.strict_min_version,
              strict_max_version: app.strict_max_version,
            },
          },
        },
      ],
    },
  },
});
assert.deepEqual(manifest, template);
const js = strFromU8(files["bootstrap.js"]);
new Script(js, { filename: "bootstrap.js" });
for (const fn of [
  "install",
  "uninstall",
  "startup",
  "shutdown",
  "onMainWindowLoad",
  "onMainWindowUnload",
]) {
  assert.ok(js.includes("function " + fn + "("), "Missing bootstrap hook " + fn);
}
assert.ok(js.includes(JSON.stringify(app.id)));
assert.ok(js.includes("renderTextSelectionPopup"));
assert.ok(js.includes("lume-v1.sqlite"));
assert.doesNotMatch(
  js,
  /setInterval\s*\(|\b(?:eval|require)\s*\(|__LUME_VERSION__|lume\.offline\.sample|runQA\(|Zotero\.Attachments\.importFromFile/,
);
const html = await readFile("dist/Lume-Preview.html", "utf8");
assert.match(html, /connect-src 'none'/);
assert.match(html, /lume\.offline\.sample/);
assert.doesNotMatch(
  html,
  /<(?:script|img|link)\b[^>]*(?:src|href)=|<!-- SCRIPT -->|__LUME_VERSION__|Services\.logins|Zotero\.Prefs\./i,
);
const scripts = [...html.matchAll(/<script>([\s\S]+?)<\/script>/g)];
assert.equal(scripts.length, 1);
new Script(scripts[0][1], { filename: "preview.js" });
const kit = unzipSync(await readFile("dist/Lume-" + pkg.version + ".zip"));
const artifacts = {
  [name]: "dist/" + name,
  [name + ".sha256"]: "dist/" + name + ".sha256",
  "Lume-Preview.html": "dist/Lume-Preview.html",
  "开始使用.txt": "docs/开始使用.txt",
  "Lume-Sample.pdf": "tests/fixtures/routing.pdf",
};
assert.deepEqual(Object.keys(kit).sort(), Object.keys(artifacts).sort());
for (const [entry, path] of Object.entries(artifacts)) {
  assert.ok(Buffer.from(kit[entry]).equals(await readFile(path)), "Incorrect kit file: " + entry);
}
for (const [name, text] of [
  ...Object.entries(files).map(([n, b]) => [n, strFromU8(b)]),
  ["preview", html],
]) {
  assert.doesNotMatch(
    text,
    /\/(?:Users|home|private\/var\/folders)\/|[A-Z]:\\Users\\|dummy-qa|lume-test@|-----BEGIN .*PRIVATE KEY-----|sk-[A-Za-z0-9_-]{24,}|sourceMappingURL=/,
    "Unexpected private or test data in " + name,
  );
}
console.log(
  "Verified " +
    name +
    " (" +
    binary.length +
    " bytes), SHA-256, release metadata, offline demo and starter ZIP.",
);
