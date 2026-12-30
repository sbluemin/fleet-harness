/**
 * Does the steps on the screen the way a person would: scroll to the control, move the cursor there, and press what is
 * really under it. Nothing here calls an API. The screen's own handlers do whatever the press does.
 */
import type { ConsoleUseKey, ConsoleUseOutcome, ConsoleUseStep, ConsoleUseView } from "@fleet-console/protocol/features/console-use/shared/contract";
import { beginAgentAction, pendingAgentRequests, personOnlyRefusals } from "../../../connection/actor.js";
import type { AgentCursor } from "./cursor.js";
import { CONTROL, createReader, findControl, isDisabled, isEditable, isPersonOnly, isSecret, OVERLAY_ATTRIBUTE, PERSON_ONLY_ATTRIBUTE, scopeOf, StepError, type Reading } from "./view.js";

const QUIET_MS = 200;
/** A chat that keeps writing never goes quiet. Without a request to wait for, the step is done by then. */
const NOISE_MS = 1_500;
const SETTLE_MS = 10_000;
const WAIT_MS = 45_000;
/** Longer than this in one call and the agent gets to look first. */
const CALL_MS = 100_000;
const TYPING_MS = 350;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, ms);
  if (signal?.aborted) done();
  else signal?.addEventListener("abort", done, { once: true });
});

export interface RunDeps {
  readonly screen: Document;
  readonly popups: () => HTMLElement | null;
  readonly cursor: AgentCursor;
  /** Resolves false when the person keeps using the screen. */
  readonly personQuiet: (signal: AbortSignal) => Promise<boolean>;
  readonly machines: () => Pick<ConsoleUseView, "callerMachine" | "chosenMachine">;
}

export function createRunner(deps: RunDeps) {
  const reader = createReader();
  const read = (): Reading => reader.read(scopeOf(deps.screen, deps.popups()));
  /** Where a key press goes: the focused control in view, which on Desktop can be in the popup document. */
  const focus = () => {
    const docs = scopeOf(deps.screen, deps.popups()).roots.map((root) => root.ownerDocument);
    const doc = docs.find((row) => row.activeElement && row.activeElement !== row.body) ?? docs[0]!;
    return { doc, element: doc.activeElement === doc.body ? null : doc.activeElement };
  };
  const documents = () => [...new Set([deps.screen, deps.popups()?.ownerDocument ?? deps.screen])];

  /** True when everything came to rest, false when a request is still going. */
  async function settle(signal: AbortSignal): Promise<boolean> {
    let changedAt = performance.now();
    const observers = documents().map((doc) => {
      const observer = new (doc.defaultView as typeof globalThis & Window).MutationObserver((records) => {
        if (records.some(({ target }) => !(target.nodeType === 1 ? target as Element : target.parentElement)?.closest(`[${OVERLAY_ATTRIBUTE}]`))) changedAt = performance.now();
      });
      observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributeFilter: ["disabled", "hidden", "aria-busy", "aria-expanded", "aria-selected", "aria-checked", "aria-disabled"] });
      return observer;
    });
    const started = performance.now();
    try {
      while (!signal.aborted) {
        await sleep(40, signal);
        const now = performance.now();
        const busy = pendingAgentRequests() > 0;
        if (!busy && (now - changedAt >= QUIET_MS || now - started >= NOISE_MS)) return true;
        if (now - started >= SETTLE_MS) return !busy;
      }
      return true;
    } finally { for (const observer of observers) observer.disconnect(); }
  }

  async function bringIntoView(element: Element, signal: AbortSignal): Promise<DOMRect> {
    let rect = element.getBoundingClientRect();
    const view = element.ownerDocument.defaultView!;
    const reduced = view.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    element.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: reduced || element.ownerDocument.hidden ? "auto" : "smooth" });
    // Scrolling and opening animations have to come to rest, or the cursor lands beside the control.
    for (let still = 0, tries = 0; still < 2 && tries < 40 && !signal.aborted; tries += 1) {
      await sleep(16, signal);
      const next = element.getBoundingClientRect();
      still = Math.abs(next.top - rect.top) < 0.5 && Math.abs(next.left - rect.left) < 0.5 && Math.abs(next.width - rect.width) < 0.5 ? still + 1 : 0;
      rect = next;
    }
    return rect;
  }
  /** A point of the control that a press would really reach, and what is there. */
  function pointOn(element: Element, rect: DOMRect): { readonly x: number; readonly y: number; readonly hit: Element } | null {
    const doc = element.ownerDocument;
    const { innerWidth, innerHeight } = doc.defaultView!;
    const [left, right] = [Math.max(0, rect.left), Math.min(innerWidth, rect.right)];
    const [top, bottom] = [Math.max(0, rect.top), Math.min(innerHeight, rect.bottom)];
    if (right - left < 1 || bottom - top < 1) return null;
    for (const [u, v] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8], [0.06, 0.5]] as const) {
      const [x, y] = [left + (right - left) * u, top + (bottom - top) * v];
      const hit = doc.elementFromPoint(x, y);
      if (hit && (hit.closest(CONTROL) === element || hit === element || (hit.closest("label") as HTMLLabelElement | null)?.control === element)) return { x, y, hit };
    }
    return null;
  }

  type Action = ReturnType<typeof beginAgentAction>;
  const allowed = (element: Element) => {
    if (isSecret(element)) throw new StepError("secret");
    if (isPersonOnly(element)) throw new StepError("humanOnly");
    if (isDisabled(element)) throw new StepError("disabled");
  };

  async function press(element: Element, action: Action, signal: AbortSignal): Promise<void> {
    allowed(element);
    const doc = element.ownerDocument;
    const view = doc.defaultView as typeof globalThis & Window;
    const first = pointOn(element, await bringIntoView(element, signal));
    if (!first) throw new StepError("covered");
    await deps.cursor.moveTo(doc, first.x, first.y, signal);
    // The person may have taken the screen while the cursor was on its way.
    if (!await deps.personQuiet(signal)) throw new StepError("userBusy");
    if (signal.aborted) return;
    // The screen may have changed on the way. What is there now is what gets pressed.
    if (!element.isConnected) throw new StepError("notFound");
    allowed(element);
    const point = pointOn(element, element.getBoundingClientRect());
    if (!point) throw new StepError("covered");
    const { x: clientX, y: clientY, hit } = point;
    const about = { bubbles: true, cancelable: true, composed: true, clientX, clientY, button: 0, detail: 1 };
    const pointer = { ...about, pointerId: 1, pointerType: "mouse", isPrimary: true };
    deps.cursor.press(doc);
    action.dispatch(() => {
      hit.dispatchEvent(new view.PointerEvent("pointerover", pointer));
      hit.dispatchEvent(new view.MouseEvent("mouseover", about));
      hit.dispatchEvent(new view.PointerEvent("pointermove", pointer));
      hit.dispatchEvent(new view.PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
      if (hit.dispatchEvent(new view.MouseEvent("mousedown", { ...about, buttons: 1 }))) {
        const focusable = hit.closest<HTMLElement>(`${CONTROL},[tabindex]`);
        if (focusable && doc.activeElement !== focusable) focusable.focus({ preventScroll: true });
      }
      hit.dispatchEvent(new view.PointerEvent("pointerup", pointer));
      hit.dispatchEvent(new view.MouseEvent("mouseup", about));
      // Links, checkboxes, labels and submit buttons do their own part on this event, as they do for a person.
      hit.dispatchEvent(new view.MouseEvent("click", about));
    });
  }

  function write(element: Element, text: string, action: Action): void {
    const view = element.ownerDocument.defaultView as typeof globalThis & Window;
    action.dispatch(() => {
      if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
        // React keeps its own copy of the value and only believes the prototype's setter.
        const prototype = element.tagName === "INPUT" ? view.HTMLInputElement.prototype : view.HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, text);
        element.dispatchEvent(new view.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
        return;
      }
      element.ownerDocument.getSelection()?.selectAllChildren(element);
      element.ownerDocument.execCommand("insertText", false, text);
    });
  }
  async function type(text: string, into: string | undefined, action: Action, signal: AbortSignal): Promise<void> {
    const reading = read();
    const takesText = (element: Element) => isEditable(element) || element.tagName === "SELECT" || element.matches("[role=combobox],[aria-haspopup=listbox]");
    const { element: focused } = focus();
    const element = into === undefined ? focused && takesText(focused) ? focused : null : findControl(into, reading, takesText);
    if (!element) throw new StepError("notFound");
    if (element.tagName === "SELECT") {
      const field = element as HTMLSelectElement;
      allowed(field);
      const wanted = text.trim().toLocaleLowerCase();
      const option = [...field.options].find((row) => row.text.trim().toLocaleLowerCase() === wanted) ?? [...field.options].find((row) => row.text.toLocaleLowerCase().includes(wanted));
      if (!option || option.disabled) throw new StepError("notFound");
      const point = pointOn(field, await bringIntoView(field, signal));
      if (!point) throw new StepError("covered");
      await deps.cursor.moveTo(field.ownerDocument, point.x, point.y, signal);
      if (signal.aborted) return;
      deps.cursor.press(field.ownerDocument);
      const view = field.ownerDocument.defaultView as typeof globalThis & Window;
      action.dispatch(() => {
        field.focus({ preventScroll: true });
        Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value")!.set!.call(field, option.value);
        field.dispatchEvent(new view.Event("input", { bubbles: true }));
        field.dispatchEvent(new view.Event("change", { bubbles: true }));
      });
      return;
    }
    if (!isEditable(element)) {
      await press(element, action, signal);
      await settle(signal);
      await press(findControl(text, read(), (row) => row.matches("[role=option],[role=menuitemradio],[role=menuitem]")), action, signal);
      return;
    }
    if (element.ownerDocument.activeElement !== element || into !== undefined) await press(element, action, signal);
    else allowed(element);
    // In a few strokes, so that whoever watches can read what is being typed.
    const strokes = Math.max(1, Math.min(12, text.length));
    for (let index = 1; index <= strokes && !signal.aborted; index += 1) {
      if (!element.isConnected) throw new StepError("notFound");
      write(element, text.slice(0, Math.ceil(text.length * index / strokes)), action);
      if (index < strokes) await sleep(TYPING_MS / strokes, signal);
    }
  }

  const CODES: Record<ConsoleUseKey, number> = { Enter: 13, Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
  async function key(name: ConsoleUseKey, action: Action, signal: AbortSignal): Promise<void> {
    const scope = scopeOf(deps.screen, deps.popups());
    const { doc, element: focused } = focus();
    const target = focused ?? doc.body;
    if (focused) {
      if (isPersonOnly(focused)) throw new StepError(isSecret(focused) ? "secret" : "humanOnly");
      const rect = await bringIntoView(focused, signal);
      await deps.cursor.moveTo(doc, rect.left + Math.min(rect.width / 2, 120), rect.top + rect.height / 2, signal);
      if (signal.aborted) return;
    }
    const view = doc.defaultView as typeof globalThis & Window;
    const about = { key: name, code: name, keyCode: CODES[name], which: CODES[name], bubbles: true, cancelable: true, composed: true };
    const form = name === "Enter" && target.tagName === "INPUT" ? (target as HTMLInputElement).form : null;
    const submitter = form && [...form.elements].find((element): element is HTMLButtonElement => element.matches("button:not([type]),button[type=submit],input[type=submit],input[type=image]")) || null;
    if (form && (isPersonOnly(form) || (submitter && isPersonOnly(submitter)))) throw new StepError("humanOnly");
    action.dispatch(() => {
      // A script's key press does nothing by itself. These are the parts a browser would do.
      if (target.dispatchEvent(new view.KeyboardEvent("keydown", about)) && target.isConnected) {
        if (name === "Enter") {
          if (form) { if (!submitter) form.requestSubmit(); else if (!submitter.disabled) form.requestSubmit(submitter); }
          else if (target.tagName === "TEXTAREA") write(target, `${(target as HTMLTextAreaElement).value}\n`, action);
          else if (target.matches("button,a[href],summary,[role=button]")) target.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
        } else if (name === "Tab") {
          const order = [...scope.roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>(`${CONTROL},[tabindex]`)])].filter((element) => element.tabIndex >= 0 && !isDisabled(element) && element.getClientRects().length > 0);
          order[(order.indexOf(target as HTMLElement) + 1) % order.length]?.focus();
        }
      }
      target.dispatchEvent(new view.KeyboardEvent("keyup", about));
    });
  }

  async function wait(text: string, signal: AbortSignal): Promise<void> {
    const wanted = text.replace(/\s+/gu, " ").trim().toLocaleLowerCase();
    const shown = () => documents().some((doc) => [...doc.body.children].some((element) => !element.matches(`[${OVERLAY_ATTRIBUTE}],script`)
      && ((element as HTMLElement).innerText ?? "").replace(/\s+/gu, " ").toLocaleLowerCase().includes(wanted)));
    const started = performance.now();
    while (!signal.aborted) {
      // A label only a screen reader hears counts too: the view shows it.
      if (shown() || read().lines.some((line) => line.name.toLocaleLowerCase().includes(wanted))) return;
      if (performance.now() - started >= WAIT_MS) throw new StepError("waitTimeout");
      await sleep(150, signal);
    }
  }

  return {
    async run(steps: readonly ConsoleUseStep[], signal: AbortSignal): Promise<ConsoleUseOutcome> {
      const started = performance.now();
      let done = 0;
      const answer = (more: Pick<ConsoleUseOutcome, "error" | "pending"> = {}): ConsoleUseOutcome => {
        const { dialog, lines } = read();
        return { done, ...more, view: { ...deps.machines(), dialog, lines } };
      };
      for (const step of steps) {
        if (!await deps.personQuiet(signal)) return answer({ error: { code: "userBusy" } });
        if (signal.aborted) break;
        const action = beginAgentAction();
        const refused = personOnlyRefusals();
        try {
          if ("click" in step) await press(findControl(step.click, read()), action, signal);
          else if ("type" in step) await type(step.type, step.into, action, signal);
          else if ("key" in step) await key(step.key, action, signal);
          else await wait(step.wait, signal);
          if (signal.aborted) break;
          const rested = await settle(signal);
          if (personOnlyRefusals() > refused) throw new StepError("humanOnly");
          if (!rested || (done + 1 < steps.length && performance.now() - started > CALL_MS)) return answer({ pending: true });
          if (signal.aborted) break;
          done += 1;
        } catch (error) {
          if (!(error instanceof StepError)) throw error;
          return answer({ error: { code: error.code, ...(error.candidates ? { candidates: error.candidates } : {}) } });
        } finally { action.settle(); }
      }
      return answer(signal.aborted ? { error: { code: "userStopped" } } : {});
    },
  };
}

/**
 * The last word on the screen side: an agent's event that reaches a person-only place is dropped there, however it got
 * there. Returns the release.
 */
export function guardPersonOnly(doc: Document, isAgentActing: () => boolean): () => void {
  const types = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "keydown", "keyup", "beforeinput", "input", "change", "submit"];
  const guard = (event: Event) => {
    const target = event.target as Element | null;
    if (!isAgentActing() || !target?.closest?.(`[${PERSON_ONLY_ATTRIBUTE}]`)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  for (const type of types) doc.defaultView?.addEventListener(type, guard, true);
  return () => { for (const type of types) doc.defaultView?.removeEventListener(type, guard, true); };
}
