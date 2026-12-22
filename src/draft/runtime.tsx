import { createElement, Fragment, useEffect, useReducer, useRef, useState, type ReactNode } from "react";

/** Minimal base class matching the draft's logic API (state, setState, lifecycle). */
export class DCLogic {
  state: any = {};
  props: any = {};
  _rerender: (() => void) | null = null;
  setState(patch: any) {
    const p = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    this._rerender?.();
  }
  componentDidMount?(): void;
  componentDidUpdate?(): void;
  componentWillUnmount?(): void;
  renderVals(): any {
    return {};
  }
}

const ATTR: Record<string, string> = {
  class: "className",
  for: "htmlFor",
  onclick: "onClick",
  onchange: "onChange",
  oninput: "onInput",
  contenteditable: "contentEditable",
  suppresscontenteditablewarning: "suppressContentEditableWarning",
  viewbox: "viewBox",
  "stroke-width": "strokeWidth",
  "fill-opacity": "fillOpacity",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
  tabindex: "tabIndex",
  maxlength: "maxLength",
  readonly: "readOnly",
  colspan: "colSpan",
  rowspan: "rowSpan",
  autocomplete: "autoComplete",
  crossorigin: "crossOrigin",
  preserveaspectratio: "preserveAspectRatio",
};
const BOOL = new Set(["multiple", "disabled", "checked", "readonly", "required", "hidden", "selected"]);
const HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
const WHOLE = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/;

function lookup(path: string, scope: any): any {
  if (path === "true") return true;
  if (path === "false") return false;
  if (path !== "" && !isNaN(Number(path))) return Number(path);
  let cur = scope;
  for (const k of path.split(".")) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}
function interp(str: string, scope: any): any {
  const w = WHOLE.exec(str);
  if (w) return lookup(w[1], scope);
  return str.replace(HOLE, (_, p) => {
    const v = lookup(p, scope);
    return v == null ? "" : String(v);
  });
}
function toStyle(css: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const d of css.split(";")) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    const k = d.slice(0, i).trim();
    const v = d.slice(i + 1).trim();
    if (!k) continue;
    o[k.startsWith("--") ? k : k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return o;
}

function conv(node: Node, scope: any, key: string | number): ReactNode {
  if (node.nodeType === 3) {
    const t = node.textContent ?? "";
    return t.includes("{{") ? String(interp(t, scope) ?? "") : t;
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const kids = (s: any) => Array.from(el.childNodes).map((c, i) => conv(c, s, i));

  if (tag === "helmet") return createElement(Fragment, { key }, ...kids(scope));
  if (tag === "sc-if") {
    const v = interp(el.getAttribute("value") ?? "", scope);
    return v ? createElement(Fragment, { key }, ...kids(scope)) : null;
  }
  if (tag === "sc-for") {
    const list = interp(el.getAttribute("list") ?? "", scope) ?? [];
    const as = el.getAttribute("as") ?? "item";
    return createElement(
      Fragment,
      { key },
      ...(list as any[]).map((item, idx) =>
        createElement(
          Fragment,
          { key: idx },
          ...Array.from(el.childNodes).map((c, i) => conv(c, { ...scope, [as]: item, $index: idx }, i)),
        ),
      ),
    );
  }
  if (tag === "style") {
    return createElement("style", { key, dangerouslySetInnerHTML: { __html: el.textContent ?? "" } });
  }

  const props: any = { key };
  for (const a of Array.from(el.attributes)) {
    const name = a.name;
    if (name.startsWith("hint-")) continue;
    const react = ATTR[name] ?? name;
    if (name === "style") {
      props.style = toStyle(String(interp(a.value, scope) ?? ""));
      continue;
    }
    let val: any = a.value.includes("{{") ? interp(a.value, scope) : a.value;
    if (BOOL.has(name) && val === "") val = true;
    if (val === undefined) continue;
    props[react] = val;
  }
  if (tag === "input" && "value" in props && !props.onChange && !props.readOnly) props.readOnly = true;
  if (tag === "textarea") return createElement("textarea", props);
  if (tag === "select" && "value" in props) {
    props.value = props.value ?? "";
  }
  return createElement(tag, props, ...kids(scope));
}

export function DCView({ template, Logic }: { template: string; Logic: new () => DCLogic }) {
  const [inst] = useState(() => new Logic());
  const [, force] = useReducer((x: number) => x + 1, 0);
  const root = useRef<Element | null>(null);
  if (!root.current && typeof document !== "undefined") {
    const t = document.createElement("template");
    t.innerHTML = template;
    root.current = t.content as unknown as Element;
  }
  inst._rerender = force;
  useEffect(() => {
    inst.componentDidMount?.();
    return () => inst.componentWillUnmount?.();
  }, [inst]);
  useEffect(() => {
    inst.componentDidUpdate?.();
  });
  if (!root.current) return null;
  const vals = inst.renderVals();
  return createElement(
    Fragment,
    null,
    ...Array.from(root.current.childNodes).map((c, i) => conv(c, vals, i)),
  );
}
