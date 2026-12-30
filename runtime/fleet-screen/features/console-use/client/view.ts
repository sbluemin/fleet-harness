/**
 * The screen as an agent reads it: the controls a person could use, numbered, and the text between them.
 *
 * `data-person-only` on a region keeps its controls to the person. They are listed without a number, `run.ts` refuses them,
 * and Core refuses what they would send. Secret and file fields are the person's wherever they are.
 */
import type { ConsoleUseLine, ConsoleUseStepError } from "@fleet-console/protocol/features/console-use/shared/contract";

export const PERSON_ONLY_ATTRIBUTE = "data-person-only";
/** What Console Use itself draws. */
export const OVERLAY_ATTRIBUTE = "data-console-use";

const ROLES = ["button", "link", "tab", "switch", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "combobox", "textbox", "searchbox", "treeitem"] as const;
export const CONTROL = `a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],${ROLES.map((role) => `[role=${role}]`).join(",")}`;
const SKIPPED = `script,style,noscript,template,canvas,video,audio,iframe,[aria-hidden=true],[hidden],[inert],[data-presence-overlay],[${OVERLAY_ATTRIBUTE}]`;
const ROW = "li,tr,article,section,fieldset,[role=row],[role=listitem],[role=group],[role=region],[role=tabpanel]";
const NAME_LIMIT = 120;
const TEXT_LIMIT = 300;

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/gu, " ").trim();
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const same = (text: string) => squash(text).toLocaleLowerCase();
const isInput = (element: Element): element is HTMLInputElement => element.tagName === "INPUT";
const isSelect = (element: Element): element is HTMLSelectElement => element.tagName === "SELECT";
const isTextArea = (element: Element): element is HTMLTextAreaElement => element.tagName === "TEXTAREA";

export function isShown(element: Element): boolean {
  return element.isConnected && !element.closest(SKIPPED)
    && (element.checkVisibility?.({ visibilityProperty: true, contentVisibilityAuto: true } as CheckVisibilityOptions) ?? true);
}
export function isSecret(element: Element): boolean {
  if (!isInput(element) && !isTextArea(element)) return false;
  return element.type === "password" || /password|one-time-code|cc-/u.test(element.autocomplete ?? "");
}
export function isPersonOnly(element: Element): boolean {
  return element.closest(`[${PERSON_ONLY_ATTRIBUTE}]`) !== null || isSecret(element) || (isInput(element) && element.type === "file");
}
export function isEditable(element: Element): element is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (isTextArea(element)) return true;
  if (isInput(element)) return !["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"].includes(element.type);
  return (element as HTMLElement).isContentEditable === true || ["", "true"].includes(element.getAttribute("contenteditable") ?? "no");
}
export const isDisabled = (element: Element) => element.matches(":disabled,[aria-disabled=true]") || ((isInput(element) || isTextArea(element)) && element.readOnly && isEditable(element));

function roleOf(element: Element): string {
  const role = element.getAttribute("role");
  if (role && (ROLES as readonly string[]).includes(role)) return role;
  if (isInput(element)) {
    if (element.type === "checkbox" || element.type === "radio") return element.type;
    if (["button", "submit", "reset", "image"].includes(element.type)) return "button";
    return element.type === "range" ? "slider" : element.type === "search" ? "searchbox" : "textbox";
  }
  return { A: "link", SELECT: "combobox", TEXTAREA: "textbox", SUMMARY: "button", BUTTON: "button" }[element.tagName] ?? "textbox";
}

/** Text as it reads on the screen, without what is hidden from readers. */
function textOf(element: Element): string {
  if (!element.querySelector("[aria-hidden=true],[hidden],style,script")) return squash((element as HTMLElement).innerText ?? element.textContent);
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) { parts.push(node.nodeValue ?? ""); return; }
    if (node.nodeType !== 1 || (node as Element).matches(SKIPPED)) return;
    parts.push(" ");
    for (const child of node.childNodes) walk(child);
    parts.push(" ");
  };
  for (const child of element.childNodes) walk(child);
  return squash(parts.join(""));
}
function labelOf(element: Element): string {
  const ids = element.getAttribute("aria-labelledby");
  if (ids) {
    const text = squash(ids.split(/\s+/u).map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "").join(" "));
    if (text) return text;
  }
  return squash(element.getAttribute("aria-label"));
}
function nameOf(element: Element): string {
  const field = isInput(element) || isTextArea(element) || isSelect(element);
  const written = field
    ? squash([...(element.labels ?? [])].map((label) => [...label.childNodes].filter((node) => !(node as Element).contains?.(element)).map((node) => node.textContent).join(" ")).join(" "))
    : textOf(element);
  const text = labelOf(element) || written || squash(element.getAttribute("title")) || squash(element.getAttribute("placeholder"))
    || (isInput(element) && ["button", "submit", "reset"].includes(element.type) ? squash(element.value) : "") || squash(element.querySelector("svg title,img[alt]")?.textContent);
  return clip(text, NAME_LIMIT);
}
function valueOf(element: Element): string | undefined {
  if (isSelect(element)) return squash(element.selectedOptions[0]?.textContent);
  if (!isEditable(element)) return element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow") ?? undefined;
  return clip(squash(isInput(element) || isTextArea(element) ? element.value : element.textContent), TEXT_LIMIT);
}
function statesOf(element: Element): string[] {
  const states: string[] = [];
  const is = (name: string, value = "true") => element.getAttribute(name) === value;
  if (element.ownerDocument.activeElement === element) states.push("focused");
  const checked = isInput(element) && (element.type === "checkbox" || element.type === "radio") ? element.checked
    : element.hasAttribute("aria-checked") ? is("aria-checked") : element.hasAttribute("aria-pressed") ? is("aria-pressed") : null;
  if (checked !== null) states.push(checked ? "on" : "off");
  if (is("aria-selected") || (element.hasAttribute("aria-current") && !is("aria-current", "false"))) states.push("selected");
  if (element.hasAttribute("aria-expanded")) states.push(is("aria-expanded") ? "expanded" : "collapsed");
  if (is("aria-busy")) states.push("busy");
  if (is("aria-invalid")) states.push("invalid");
  if (isDisabled(element)) states.push("disabled");
  return states;
}

export interface Control { readonly element: Element; readonly line: ConsoleUseLine }
export interface Reading { readonly dialog: string | null; readonly lines: readonly ConsoleUseLine[]; readonly controls: readonly Control[] }

export interface Scope { readonly roots: readonly Element[]; readonly dialog: string | null }
/** The dialog, menu or popover on top, or the whole screen. */
export function scopeOf(screen: Document, popups: Element | null): Scope {
  const open = [...(popups?.querySelectorAll("[data-popup-mode=modal]") ?? []), ...screen.querySelectorAll("[aria-modal=true]")]
    .filter((element) => element.firstElementChild && isShown(element) && !element.closest(SKIPPED));
  const top = open.at(-1);
  if (top) {
    const named = top.matches("[role]") ? top : top.querySelector("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]") ?? top;
    return { roots: [top], dialog: clip(labelOf(named) || squash(named.querySelector("h1,h2,h3,[role=heading]")?.textContent), NAME_LIMIT) };
  }
  // A notice that asks for nothing still tells the agent how its action went.
  return { roots: [screen.body, ...(popups && !screen.body.contains(popups) ? [popups] : [])], dialog: null };
}

/** Numbers stay with their control for the life of the document, also when the screen draws the same control again. */
export function createReader() {
  const ids = new WeakMap<Element, number>();
  const known = new Map<number, { element: WeakRef<Element>; readonly sameAs: string }>();
  let next = 1;

  const numberFor = (element: Element, sameAs: string): number => {
    const held = ids.get(element);
    if (held !== undefined) return held;
    for (const [id, row] of known) {
      if (row.sameAs !== sameAs || row.element.deref()?.isConnected) continue;
      row.element = new WeakRef(element);
      ids.set(element, id);
      return id;
    }
    const id = next++;
    ids.set(element, id);
    known.set(id, { element: new WeakRef(element), sameAs });
    return id;
  };

  function read(scope: Scope): Reading {
    const found: { readonly element: Element | null; readonly line: ConsoleUseLine }[] = [];
    const say = (text: string) => {
      const name = clip(squash(text), TEXT_LIMIT);
      if (name && found.at(-1)?.line.name !== name) found.push({ element: null, line: { name } });
    };
    const walk = (element: Element, inside: boolean) => {
      if (element.matches(SKIPPED) || !isShown(element)) return;
      if (element.matches(CONTROL)) {
        const name = nameOf(element);
        const value = isPersonOnly(element) ? undefined : valueOf(element);
        const options = isSelect(element) ? [...element.options].slice(0, 20).map((option) => squash(option.textContent)).join(" / ") : "";
        found.push({ element, line: { role: roleOf(element), name, ...(value !== undefined ? { value } : {}), ...(options ? { context: clip(options, TEXT_LIMIT) } : {}) } });
        // A row can be a control and still hold its own buttons.
        if (!isSelect(element)) for (const child of element.children) walk(child, true);
        return;
      }
      if (!inside && !element.querySelector(CONTROL)) {
        const text = textOf(element);
        if (!text) return;
        if (text.length <= TEXT_LIMIT || !element.firstElementChild) { say(text); return; }
      }
      for (const child of element.childNodes) {
        if (child.nodeType === 1) walk(child as Element, inside);
        else if (child.nodeType === 3 && !inside) say(child.nodeValue ?? "");
      }
    };
    for (const root of scope.roots) walk(root, false);

    const counts = new Map<string, number>();
    for (const { element, line } of found) if (element) counts.set(`${line.role} ${line.name}`, (counts.get(`${line.role} ${line.name}`) ?? 0) + 1);
    const controls: Control[] = [];
    const lines = found.map(({ element, line }): ConsoleUseLine => {
      if (!element) return line;
      const place = line.context ?? (counts.get(`${line.role} ${line.name}`)! > 1 || !line.name ? placeOf(element, line.name) : undefined);
      const about = { ...line, ...(place ? { context: place } : {}) };
      if (isPersonOnly(element)) {
        const own = { name: about.name || roleOf(element), ...(place ? { context: place } : {}), personOnly: true as const };
        controls.push({ element, line: own });
        return own;
      }
      const states = statesOf(element);
      const shown = { id: numberFor(element, `${line.role}\n${line.name}\n${place ?? ""}`), ...about, ...(states.length ? { states } : {}) };
      controls.push({ element, line: shown });
      return shown;
    });
    return { dialog: scope.dialog, lines, controls };
  }
  return { read };
}
/** What tells this control from the others of the same name: the row or section it sits in. */
function placeOf(element: Element, name: string): string | undefined {
  for (let row = element.parentElement?.closest(ROW); row; row = row.parentElement?.closest(ROW)) {
    const text = labelOf(row) || squash(row.querySelector("h1,h2,h3,h4,strong,[role=heading]")?.textContent) || textOf(row).replace(name, "").trim();
    if (text && text !== name) return clip(text, 60);
  }
  return undefined;
}

export class StepError extends Error {
  constructor(readonly code: ConsoleUseStepError, readonly candidates?: readonly string[]) { super(code); }
}
const shortLine = ({ id, role, name, context }: ConsoleUseLine) => `#${id} ${role} ${name}${context ? ` · ${context}` : ""}`;

/** `#7`, or a name: the exact one first, then the only one that contains it. */
export function findControl(target: string, reading: Reading, accept: (element: Element) => boolean = () => true): Element {
  const number = /^#(\d+)$/u.exec(target.trim())?.[1];
  if (number) {
    const found = reading.controls.find(({ line }) => line.id === Number(number));
    if (!found) throw new StepError("notFound");
    return found.element;
  }
  const wanted = same(target);
  const usable = reading.controls.filter(({ element }) => accept(element));
  const named = (test: (name: string) => boolean) => usable.filter(({ line }) => test(same(line.name)));
  const exact = named((name) => name === wanted);
  let found: readonly Control[] = exact.length ? exact : wanted ? named((name) => name.includes(wanted)) : [];
  // The same words on a disabled twin or on a row around the button are not a real choice.
  if (found.length > 1) found = narrowed(found);
  if (!found.length) throw new StepError("notFound");
  if (found.length > 1) throw new StepError("ambiguous", found.filter(({ line }) => line.id !== undefined).slice(0, 8).map(({ line }) => shortLine(line)));
  return found[0]!.element;
}
function narrowed(found: readonly Control[]): readonly Control[] {
  const enabled = found.filter(({ element }) => !isDisabled(element));
  const rows = enabled.length ? enabled : found;
  const inner = rows.filter(({ element }) => !rows.some((other) => other.element !== element && element.contains(other.element)));
  return inner.length ? inner : rows;
}
