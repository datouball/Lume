import { build } from "esbuild";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { zipSync, strToU8 } from "fflate";
import { createHash } from "node:crypto";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const manifest = JSON.parse(await readFile("addon/manifest.json", "utf8"));
if (pkg.version !== manifest.version) throw Error("Manifest/package version mismatch");
const dest = "dist";
await mkdir(dest, { recursive: true });
const base = {
  bundle: true,
  write: false,
  target: "firefox140",
  platform: "browser",
  format: "iife",
  define: { __LUME_VERSION__: JSON.stringify(pkg.version) },
  loader: { ".css": "text" },
  legalComments: "none",
  charset: "utf8",
};
const result = await build({
  ...base,
  entryPoints: ["src/zotero/entry.ts"],
  globalName: "LumeBootstrap",
  footer: {
    js: `
function install() {}
function startup() { LumeBootstrap.start(); }
function shutdown() { return LumeBootstrap.stop(); }
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
`,
  },
});
const repo = process.env.LUME_RELEASE_REPO;
const zotero = manifest.applications.zotero;
if (repo) {
  if (!/^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(repo))
    throw Error("Invalid release repository");
  manifest.homepage_url = `https://github.com/${repo}`;
  zotero.update_url = manifest.homepage_url + "/releases/latest/download/updates.json";
}
const files = {
  "manifest.json": strToU8(JSON.stringify(manifest, null, 2)),
  "bootstrap.js": result.outputFiles[0].contents,
  "icon.svg": new Uint8Array(await readFile("addon/icon.svg")),
};
const bytes = zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) });
const name = `Lume-${pkg.version}.xpi`;
const digest = createHash("sha256").update(bytes).digest("hex");
await writeFile(dest + "/" + name, bytes);
await writeFile(dest + "/" + name + ".sha256", `${digest}  ${name}\n`);
console.log(`${dest}/${name}  ${bytes.length} bytes`);
if (repo) {
  const update = {
    addons: {
      [zotero.id]: {
        updates: [
          {
            version: pkg.version,
            update_link: manifest.homepage_url + "/releases/download/v" + pkg.version + "/" + name,
            update_hash: "sha256:" + digest,
            applications: {
              zotero: {
                strict_min_version: zotero.strict_min_version,
                strict_max_version: zotero.strict_max_version,
              },
            },
          },
        ],
      },
    },
  };
  await writeFile(dest + "/updates.json", JSON.stringify(update, null, 2) + "\n");
} else {
  // A local build must never reuse a release manifest pointing at a different XPI.
  await rm(dest + "/updates.json", { force: true });
}
{
  const bundle = await build({
    ...base,
    entryPoints: ["demo/preview.ts"],
    target: ["chrome112", "firefox128", "safari16.5"],
  });
  const html = (await readFile("demo/shell.html", "utf8")).replace(
    "<!-- SCRIPT -->",
    () =>
      "<script>" + bundle.outputFiles[0].text.replaceAll("</script", "<\\/script") + "</script>",
  );
  await writeFile(dest + "/Lume-Preview.html", html);
}
// The downloadable kit uses a strict allowlist. Never zip the worktree, a
// developer's Zotero profile, the test driver or another plugin's XPI.
const kit = zipSync(
  {
    [name]: bytes,
    [name + ".sha256"]: await readFile(dest + "/" + name + ".sha256"),
    "开始使用.txt": await readFile("docs/开始使用.txt"),
    "Lume-Sample.pdf": await readFile("tests/fixtures/routing.pdf"),
    "Lume-Preview.html": await readFile(dest + "/Lume-Preview.html"),
  },
  { level: 9, mtime: new Date(2020, 0, 1) },
);
await writeFile(dest + "/Lume-" + pkg.version + ".zip", kit);
