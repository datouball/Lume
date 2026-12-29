import test from "node:test";
import assert from "node:assert/strict";
import { defaults, type Profile, type Passage } from "../src/core/model.ts";
import { Credentials, readSettings, writeSettings } from "../src/zotero/storage.ts";
import { ZoteroNotes, usable } from "../src/zotero/annotations.ts";
import { paperTitle } from "../src/zotero/title.ts";
import type { ZItem } from "../src/zotero/api.d.ts";

// This file runs in a separate Node test process with no access to a real profile.
const prefs = new Map<string, unknown>();
const items = new Map<string, ZItem>();
const logins = new Set<Login>();
class Login {
  origin: string;
  realm: string;
  username: string;
  password: string;
  constructor(origin: string, _form: null, realm: string, username: string, password: string) {
    this.origin = origin;
    this.realm = realm;
    this.username = username;
    this.password = password;
  }
}
Object.assign(globalThis, {
  Zotero: {
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: string) => prefs.set(key, value),
    },
    Items: { getByLibraryAndKey: (_library: number, key: string) => items.get(key) },
  },
  Components: {
    Constructor: function () {
      return Login;
    },
    interfaces: {},
  },
  Services: {
    logins: {
      findLogins: (origin: string, _form: null, realm: string) =>
        [...logins].filter((l) => l.origin === origin && l.realm === realm),
      addLoginAsync: async (l: Login) => {
        logins.add(l);
      },
      removeLogin: (l: Login) => logins.delete(l),
      modifyLogin: (old: Login, next: Login) => {
        logins.delete(old);
        logins.add(next);
      },
    },
  },
});
const profile: Profile = {
  id: "ai:test",
  name: "Test",
  model: "test",
  base: "https://example.org/v1",
  temperature: 0.2,
  seconds: 20,
};
test("private values are excluded from settings, missing engines cannot silently send to Bing", () => {
  prefs.clear();
  assert.deepEqual(readSettings(), defaults());
  writeSettings({
    ...defaults(),
    profiles: [{ ...profile, ...{ apiKey: "qa-only" } }],
    engine: profile.id,
  });
  assert.deepEqual(readSettings().profiles, [profile]);
  assert.doesNotMatch(String(prefs.get("lume.settings.v1")), /qa-only/);
  writeSettings({ ...defaults(), profiles: [], engine: profile.id });
  assert.equal(readSettings().autoSelect, false);
  assert.equal(readSettings().autoComment, false);
  prefs.set("lume.settings.v1", "{bad");
  assert.equal(readSettings().autoSelect, false);
  assert.equal(readSettings().autoComment, false);
});
test("login records are endpoint-bound, removable and separate from third-party accounts", async () => {
  const creds = new Credentials();
  const unrelated = new Login("https://example.org", null, "unrelated", profile.id, "unrelated");
  logins.add(unrelated);
  await creds.update(profile, "first", false);
  await creds.update(profile, "second", false, profile);
  assert.equal(creds.read(profile), "second");
  assert.equal(creds.read({ ...profile, id: "ai:second" }), "");
  const moved = { ...profile, base: "https://second.example.org/v1" };
  assert.equal(creds.read(moved), "");
  await assert.rejects(creds.update(moved, "", false, profile), /地址已更改/);
  assert.equal(creds.read(profile), "second");
  await creds.update(moved, "third", false, profile);
  assert.equal(creds.read(profile), "");
  assert.equal(creds.read(moved), "third");
  await creds.update(moved, "", true, moved);
  assert.deepEqual([...logins], [unrelated]);
});
const line: Passage = {
  text: "Model routing.",
  pageLabel: "1",
  sortIndex: "00000|000001|00010",
  position: { pageIndex: 0, rects: [[10, 20, 75, 34]] },
};
function mockNotes() {
  const note = {
    id: 7,
    libraryID: 5,
    key: "N",
    parentID: 1,
    isAnnotation: () => true,
    isEditable: () => true,
    annotationText: line.text,
    annotationType: "highlight",
    annotationPageLabel: line.pageLabel,
    annotationComment: "",
    annotationPosition: JSON.stringify(line.position),
    annotationSortIndex: line.sortIndex,
    saveTx: async () => {},
  } as unknown as ZItem;
  const attachment = {
    id: 1,
    libraryID: 5,
    isEditable: () => true,
    getAnnotations: () => [note],
  } as unknown as ZItem;
  items.set(note.key, note);
  const link = { key: note.key, ids: ["a"], written: "", source: line.text };
  return { notes: new ZoteroNotes(attachment), note, link };
}
test("an explicit bookmark fills a blank highlight but never takes ownership of a preexisting comment", async () => {
  const { notes, note } = mockNotes();
  assert.equal(await notes.create(line, "模型路由。"), "N");
  assert.equal(note.annotationComment, "模型路由。");
  await assert.rejects(notes.create(line, "模型路由。"), /已有批注/);
  await assert.rejects(notes.create(line, "另一种翻译。"), /已有批注/);
  assert.equal(note.annotationComment, "模型路由。");
});
test("external, locked, deleted and unrelated annotations are never rewritten", async () => {
  const { notes, note, link } = mockNotes();
  for (const patch of [
    { annotationIsExternal: true },
    { isEditable: () => false },
    { deleted: true },
    { annotationType: "note" },
  ]) {
    assert.equal(usable({ ...note, ...patch }), false);
  }
  note.parentID = 22;
  assert.equal(await notes.replace(link, "译文"), "changed");
  note.parentID = 1;
  note.annotationText = "Other text.";
  assert.equal(await notes.replace(link, "译文"), "changed");
  note.deleted = true;
  assert.equal(await notes.replace(link, "译文"), "missing");
  assert.equal(note.annotationComment, "");
});
test("a failed native save restores the original in-memory comment without erasing concurrent edits", async () => {
  const { notes, note, link } = mockNotes();
  note.saveTx = async () => {
    throw new Error("write error");
  };
  await assert.rejects(notes.replace(link, "译文"), /write error/);
  assert.equal(note.annotationComment, "");
  note.saveTx = async () => {
    note.annotationComment = "用户写入";
    throw new Error("write error");
  };
  await assert.rejects(notes.replace(link, "译文"), /write error/);
  assert.equal(note.annotationComment, "用户写入");
});

test("existing profiles keep the model default and save both language choices and per-profile effort", () => {
  prefs.clear();
  const old = { ...defaults(), engine: profile.id, profiles: [profile], autoSelect: false };
  const raw = JSON.stringify(old, (k, v) =>
    ["popupLanguage", "target"].includes(k) ? undefined : v,
  );
  prefs.set("lume.settings.v1", raw);
  assert.deepEqual(readSettings(), old);
  const next = {
    ...old,
    popupLanguage: "en" as const,
    target: "en" as const,
    profiles: [
      { ...profile, reasoningEffort: "high" as const },
      { ...profile, id: "ai:other" as const },
    ],
  };
  writeSettings(next);
  assert.deepEqual(readSettings(), next);
  assert.equal(readSettings().profiles[1].reasoningEffort, undefined);
});

test("prefer bibliographic titles, ignore placeholder titles, filenames, paths and inaccessible metadata", () => {
  const item = (value: string) =>
    ({
      libraryID: 1,
      id: 8,
      getField: (field: string) => (field === "title" ? value : ""),
    }) as unknown as ZItem;
  const child = {
    ...item("Useful attachment title"),
    parentID: 7,
    attachmentFilename: "download.pdf",
  };
  Object.assign(Zotero.Items, { get: () => item("  A <i>title</i>\nwith x<sup>2</sup>  ") });
  assert.equal(paperTitle(child), "A title with x2");
  Object.assign(Zotero.Items, { get: () => undefined });
  assert.equal(paperTitle(child), "Useful attachment title");
  for (const raw of [
    "PDF",
    "Full Text PDF",
    "file:///tmp/file.pdf",
    "/tmp/a",
    "download",
    "Doc.PDF",
    "",
  ]) {
    assert.equal(paperTitle({ ...item(raw), attachmentFilename: "download.pdf" }), undefined);
  }
  assert.equal(
    paperTitle({
      ...item(""),
      getField() {
        throw Error("missing");
      },
    }),
    undefined,
  );
});
