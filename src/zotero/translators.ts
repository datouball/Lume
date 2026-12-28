import { Notice, type Flags, type Profile, type Request } from "../core/model.ts";
import { aiTranslate, freeTranslate } from "../core/services.ts";
import { Credentials } from "./storage.ts";

export function flags(): Flags {
  const provider = typeof Zotero.PDFTranslate?.api?.translate === "function";
  return {
    provider,
    auto: provider && !!Zotero.Prefs.get("ZoteroPDFTranslate.enableAuto"),
    comment: provider && !!Zotero.Prefs.get("ZoteroPDFTranslate.enableComment"),
  };
}
export class Translator {
  keys = new Credentials();
  controllers = new Set<AbortController>();
  private async api(req: Request, key: string) {
    const win = Zotero.getMainWindow();
    const controller = new win.AbortController();
    this.controllers.add(controller);
    try {
      return await aiTranslate(req, key, fetch, controller);
    } finally {
      this.controllers.delete(controller);
    }
  }
  async translate(req: Request) {
    if (!req.service.startsWith("ai:")) {
      const api = Zotero.PDFTranslate?.api;
      return freeTranslate(req, api?.translate?.bind(api));
    }
    if (!req.profile) throw new Notice("请先配置 AI 服务。");
    return this.api(req, this.keys.read(req.profile));
  }
  async test(profile: Profile, secret: string, clear: boolean) {
    const key = clear ? "" : secret.trim() || this.keys.read(profile);
    return (
      await this.api(
        { service: profile.id, profile, source: "A small model can help.", terms: [] },
        key,
      )
    ).translation;
  }
  stop() {
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }
}
