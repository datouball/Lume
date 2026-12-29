import { clean } from "../core/text.ts";
import type { UI } from "./kit.ts";

// Chromium can retarget document selections to the shadow host.
export function selectedText(el: HTMLElement) {
  const root = el.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
  const s = root.getSelection?.() ?? el.ownerDocument.getSelection();
  if (!s || s.isCollapsed || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return "";
  return clean(s.toString());
}

export function contextActions(ui: UI, e: MouseEvent, actions: [string, () => unknown][]) {
  e.preventDefault();
  e.stopPropagation();
  const parent = (e.currentTarget as HTMLElement).parentElement!;
  const menu = ui.e("div", "lume-context");
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  menu.style.cssText =
    "position:fixed;inset:auto;margin:0;padding:4px;border:1px solid #8884;border-radius:9px;background:var(--paper,Canvas);color:var(--ink,CanvasText);box-shadow:0 4px 18px #0002;font:14px/1.5 system-ui";
  for (const [label, run] of actions) {
    const button = ui.btn(label, () => {
      menu.hidePopover();
      return run();
    });
    button.setAttribute("role", "menuitem");
    button.style.cssText =
      "display:block;width:100%;padding:5px 12px;text-align:start;cursor:pointer;color:inherit;font:inherit;background:transparent;border:none;border-radius:5px";
    button.onpointerenter = () => {
      button.style.background = "var(--wash,#8882)";
    };
    button.onpointerleave = () => {
      button.style.background = "transparent";
    };
    menu.append(button);
  }
  menu.addEventListener("keydown", (ev) => ev.stopPropagation());
  menu.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  menu.addEventListener("toggle", () => {
    if (!menu.matches(":popover-open")) menu.remove();
  });
  parent.append(menu);
  menu.showPopover();
  const win = ui.doc.defaultView!;
  menu.style.left = Math.max(4, Math.min(e.clientX, win.innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top = Math.max(4, Math.min(e.clientY, win.innerHeight - menu.offsetHeight - 6)) + "px";
  menu.querySelector("button")?.focus({ preventScroll: true });
}

export function translatedMenu(
  ui: UI,
  e: MouseEvent,
  word: string,
  save: () => void,
  copy: (text: string) => Promise<void>,
  english = false,
) {
  if (!word || word.length > 200 || !/\p{Script=Han}/u.test(word)) return;
  contextActions(ui, e, [
    [english ? "Add term" : "设为术语", save],
    [english ? "Copy" : "复制", () => copy(word)],
  ]);
}
