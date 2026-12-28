import { Runtime } from "./runtime.ts";
let app: Runtime | undefined;
let stopped = false;
export function start() {
  stopped = false;
  void Promise.all([Zotero.initializationPromise, Zotero.uiReadyPromise])
    .then(() => {
      if (stopped || app) return;
      app = new Runtime();
      app.start();
    })
    .catch(() => Zotero.logError(new Error("[Lume] Could not initialize the reader extension.")));
}
export async function stop() {
  stopped = true;
  await app?.stop();
  app = undefined;
}
