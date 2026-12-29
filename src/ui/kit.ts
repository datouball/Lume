export const ns = "http://www.w3.org/1999/xhtml";
const svg = "http://www.w3.org/2000/svg";
const paths = {
  mark: "M2 12c4-.5 6 .5 10 3 4-2.5 6-3.5 10-3v8c-4-.4-7 .6-10 2-3-1.4-6-2.4-10-2z M12 15v7 M7.9 10a4.1 4.1 0 0 1 8.2 0 M12 1.5v1.4 M5 4.5l1.2 1.2 M19 4.5l-1.2 1.2 M2.3 8.6l1.4.5 M21.7 8.6l-1.4.5",
  close: "M6 6l12 12M18 6 6 18",
  back: "M14.5 5 7.5 12l7 7",
  next: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  copy: "M9 9h11v12H9zM15 5V3H4v12h1",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3.5 2",
  save: "M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4z",
  edit: "M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1z M14 6l4 4",
  retry: "M20 5v6h-6M4 19v-6h6M19 10a7.5 7.5 0 0 0-13-3M5 14a7.5 7.5 0 0 0 13 3",
  more: "M4 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0 M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0 M18 12a1 1 0 1 0 2 0 1 1 0 1 1-2 0",
  book: "M3 4h5q3 0 4 3 1-3 4-3h5v15h-5q-3 0-4 2-1-2-4-2H3zM12 7v14",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  check: "m4 12 5.2 5.2L20 6.4",
  trash: "M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7",
  config: "M3 6h6m4 0h8M3 12h11m4 0h3M3 18h3m4 0h11M9 4h4v4H9zM14 10h4v4h-4zM6 16h4v4H6z",
  service: "M5 3h14v7H5zM5 14h14v7H5zM8 6.5h1m-1 11h1",
  paused: "M8 5v14M16 5v14",
  play: "M7 4v16l12-8z",
  locate: "M12 2v4m0 12v4M2 12h4m12 0h4M12 4a8 8 0 1 0 .001 0 M12 10a2 2 0 1 0 .001 0",
  help: "M12 3a9 9 0 1 0 .001 0M9.5 9a2.5 2.5 0 1 1 4.6 1.5c-.8 1-2.1 1.4-2.1 3M12 16.7v.3",
  warn: "M12 3 2 21h20zM12 10v4m0 3v.3",
  quote: "M4 7h16M4 12h16M4 17h10",
  fold: "M3 4h18v16H3zM15 4v16m-7-5 3-3-3-3",
  local: "M5 5h14v14H5zM8 5v5h8V5m-7 14v-5h6v5",
  pen: "M5 15 16 4l4 4L9 19H5zM3 22h18",
};
export type Icon = keyof typeof paths;
export type Child = string | Node | null | undefined | false;
export class UI {
  doc: Document;
  onError: (e: unknown) => void;
  constructor(doc: Document, onError: (e: unknown) => void) {
    this.doc = doc;
    this.onError = onError;
  }
  e<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls = "",
    ...items: Child[]
  ): HTMLElementTagNameMap[K] {
    const node = this.doc.createElementNS(ns, tag) as HTMLElementTagNameMap[K];
    if (cls) node.className = cls;
    for (const item of items) if (item) node.append(item);
    return node;
  }
  icon(name: Icon, size = 17) {
    const icon = this.doc.createElementNS(svg, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", String(size));
    icon.setAttribute("height", String(size));
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.65");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.setAttribute("aria-hidden", "true");
    const path = this.doc.createElementNS(svg, "path");
    path.setAttribute("d", paths[name]);
    icon.append(path);
    return icon;
  }
  btn(label: string, click: (e: MouseEvent) => unknown, cls = "", ...items: Child[]) {
    const button = this.e("button", cls, ...(items.length ? items : [label]));
    button.title = label;
    button.setAttribute("aria-label", label);
    button.type = "button";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      try {
        Promise.resolve(click(event)).catch(this.onError);
      } catch (e) {
        this.onError(e);
      }
    });
    return button;
  }
  iconButton(label: string, icon: Icon, click: (e: MouseEvent) => unknown, cls = "") {
    return this.btn(label, click, "icon " + cls, this.icon(icon));
  }
  input(label: string, value = "", placeholder = "", type = "text") {
    const el = this.e("input", "field");
    el.type = type;
    el.placeholder = placeholder;
    el.value = value;
    el.setAttribute("aria-label", label);
    el.autocomplete = "off";
    el.spellcheck = false;
    return el;
  }
  field(title: string, input: HTMLElement) {
    return this.e("label", "field-label", title, input);
  }
  select<T extends string>(
    title: string,
    options: Record<T, string>,
    value: T,
    change?: (v: T) => void,
  ) {
    const select = this.e("select", "field");
    select.setAttribute("aria-label", title);
    for (const k of Object.keys(options) as T[]) {
      const option = this.e("option", "", options[k]);
      option.value = k;
      select.append(option);
    }
    select.value = value;
    if (change) select.addEventListener("change", () => change(select.value as T));
    return select;
  }
  toggle(title: string, value: boolean, change: (v: boolean) => void) {
    const input = this.e("input", "switch");
    input.type = "checkbox";
    input.checked = value;
    input.addEventListener("change", () => {
      change(input.checked);
    });
    return this.e("label", "switch-row", title, input);
  }
  row(title: string, icon: Icon, action: () => unknown, right = "") {
    return this.btn(
      title,
      action,
      "menu-row",
      this.icon(icon),
      this.e("span", "grow", title),
      right && this.e("span", "subtle", right),
      this.icon("next", 13),
    );
  }
  divider() {
    return this.e("hr", "rule");
  }
  tip(text: string) {
    return this.e("p", "tip", text);
  }
  illustration() {
    const img = this.doc.createElementNS(svg, "svg");
    img.setAttribute("class", "illustration");
    img.setAttribute("viewBox", "0 0 180 112");
    img.setAttribute("aria-hidden", "true");
    function shape(d: string, color: string, fill: string, width = "1.35") {
      const p = img.ownerDocument.createElementNS(svg, "path");
      p.setAttribute("d", d);
      p.setAttribute("fill", fill);
      p.setAttribute("stroke", color);
      p.setAttribute("stroke-width", width);
      p.setAttribute("stroke-linecap", "round");
      p.setAttribute("stroke-linejoin", "round");
      img.append(p);
    }
    shape("M38 77a52 52 0 1 1 104 0Z", "none", "var(--wash)");
    shape("M68 60a22 22 0 1 1 44 0Z", "none", "var(--sun)");
    shape(
      "M90 25v-6M62 36l-5-5m61 5 5-5M47 53l-7-1m93 1 7-1 M26 32v8m-4-4h8M154 24v6m-3-3h6",
      "var(--sun)",
      "none",
      "2",
    );
    shape("M13 90h154M36 96h20m85 0h8", "var(--border)", "none");
    shape(
      "M30 62q25-3 60 11 27-14 60-11l8 26q-39-3-68 5-34-8-68-5Z",
      "currentColor",
      "var(--wash)",
    );
    shape(
      "M38 54q27-3 52 13 24-16 52-13l9 29q-31-3-61 9-30-12-61-9Z M90 67v25",
      "currentColor",
      "var(--page)",
      "1.7",
    );
    shape(
      "M46 62q17 0 33 9M43 68q18 0 35 9M101 70q15-8 32-9M102 76q16-8 34-9",
      "var(--muted)",
      "none",
      "1.1",
    );
    return img;
  }
}
