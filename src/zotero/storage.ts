import {
  blank,
  defaults,
  names,
  Notice,
  type Paper,
  type PaperStore,
  type Preferences,
  type Profile,
} from "../core/model.ts";
import { endpoint, validateProfile } from "../core/services.ts";
import { validPosition } from "../core/text.ts";
import type { SQLite } from "./api.d.ts";

const preferencesKey = "lume.settings.v1";
export function readSettings(): Preferences {
  const defaultsOnly = defaults();
  try {
    const json = Zotero.Prefs.get(preferencesKey);
    if (typeof json !== "string") return defaultsOnly;
    const p = JSON.parse(json) as Preferences;
    const profiles = p.profiles.filter((v) => /^ai:[a-z0-9-]+$/i.test(v.id)).map(validateProfile);
    const knownEngine = Object.hasOwn(names, p.engine) || profiles.some((o) => o.id === p.engine);
    return {
      profiles,
      engine: knownEngine ? p.engine : defaultsOnly.engine,
      theme: ["white", "paper", "night"].includes(p.theme) ? p.theme : defaultsOnly.theme,
      font: ["serif", "kai", "sans"].includes(p.font) ? p.font : defaultsOnly.font,
      size: Number.isInteger(p.size) && p.size >= 14 && p.size <= 28 ? p.size : defaultsOnly.size,
      leading: [1.55, 1.85, 2.15].includes(p.leading) ? p.leading : defaultsOnly.leading,
      width:
        Number.isInteger(p.width) && p.width >= 240 && p.width <= 900
          ? p.width
          : defaultsOnly.width,
      // A missing service is never permission to send the selection elsewhere.
      autoComment: knownEngine && p.autoComment === true,
      autoSelect: knownEngine && p.autoSelect === true,
      popupLanguage:
        p.popupLanguage === "en" || p.popupLanguage === "zh" ? p.popupLanguage : "auto",
      target: p.target === "en" ? "en" : "zh-CN",
    };
  } catch {
    return { ...defaultsOnly, autoSelect: false, autoComment: false };
  }
}
export function writeSettings(p: Preferences) {
  Zotero.Prefs.set(
    preferencesKey,
    JSON.stringify({ ...p, profiles: p.profiles.map(validateProfile) }),
  );
}

// Store only a Lume-specific login. Never read any unrelated service's passwords.
const ORIGIN = "chrome://lume-reader";
const realm = (p: Profile) => "Lume " + p.id + " " + endpoint(p.base);
function find(p: Profile) {
  return Services.logins.findLogins(ORIGIN, null, realm(p)).find((l) => l.username === p.id);
}
export class Credentials {
  has(p: Profile) {
    try {
      return !!find(p);
    } catch {
      return false;
    }
  }
  read(p: Profile) {
    try {
      return find(p)?.password || "";
    } catch {
      throw new Notice("无法读取微光的密钥，请检查登录管理器。");
    }
  }
  remove(p: Profile) {
    try {
      const existing = find(p);
      if (existing) Services.logins.removeLogin(existing);
    } catch {
      throw new Notice("无法移除本机密钥，请检查登录管理器。");
    }
  }
  async update(p: Profile, secret: string, clear: boolean, old?: Profile) {
    const moved = !!old && endpoint(p.base) !== endpoint(old.base);
    if (moved && old && !clear && !secret.trim() && this.has(old))
      throw new Notice("地址已更改。请重新输入密钥或勾选清除。");
    try {
      if (clear) this.remove(p);
      else if (secret.trim()) {
        const Login = new Components.Constructor(
          "@mozilla.org/login-manager/loginInfo;1",
          Components.interfaces.nsILoginInfo,
          "init",
        );
        const login = new Login(ORIGIN, null, realm(p), p.id, secret.trim(), "", "");
        const existing = find(p);
        if (existing) Services.logins.modifyLogin(existing, login);
        else await Services.logins.addLoginAsync(login);
      }
      if (moved && old) this.remove(old);
    } catch {
      throw new Notice("密钥未能保存，请检查 Zotero 登录管理器。");
    }
  }
}

export class Cache implements PaperStore {
  private connection?: Promise<SQLite>;
  private async open() {
    const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
    // A separate connection in the profile. Never use Zotero.DB or its data directory.
    const db = await Sqlite.openConnection({
      path: PathUtils.join(Zotero.Profile.dir, "lume-v1.sqlite"),
    });
    try {
      await db.execute(
        "CREATE TABLE IF NOT EXISTS papers (id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
      );
      return db;
    } catch (e) {
      await db.close();
      throw e;
    }
  }
  private db() {
    return (this.connection ??= this.open().catch((e) => {
      this.connection = undefined;
      throw e;
    }));
  }
  async load(key: string): Promise<Paper> {
    const db = await this.db();
    const rows = await db.execute("SELECT payload FROM papers WHERE id=:id", { id: key });
    if (!rows.length) return blank();
    const paper = JSON.parse(String(rows[0].getResultByName("payload"))) as Paper;
    if (
      paper.version !== 1 ||
      !Array.isArray(paper.lines) ||
      !Array.isArray(paper.links) ||
      !Array.isArray(paper.terms) ||
      paper.lines.some(
        (l) => !validPosition(l.position) || !l.id || typeof l.translation !== "string",
      )
    ) {
      throw new Notice("缓存格式异常，已停止写入以保留原文件。");
    }
    return paper;
  }
  async save(key: string, paper: Paper) {
    const db = await this.db();
    if (!paper.terms.length && !paper.lines.length) {
      await db.execute("DELETE FROM papers WHERE id=:id", { id: key });
    } else {
      await db.execute("INSERT OR REPLACE INTO papers (id, payload) VALUES (:id, :payload)", {
        id: key,
        payload: JSON.stringify(paper),
      });
    }
  }
  async close() {
    const db = await this.connection;
    this.connection = undefined;
    await db?.close();
  }
}
