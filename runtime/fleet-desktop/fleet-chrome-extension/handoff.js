// Keep the human's decision independent of the agent's turn and document lifetime.
const key = id => "fleetHandoff:" + id;
const modes = new Map();
const ready = globalThis.chrome?.storage?.session?.get(null).then(data => {
  for (const [name, mode] of Object.entries(data ?? {})) {
    if (name.startsWith(key(""))) modes.set(Number(name.slice(key("").length)), mode);
  }
});

// Invalidate even an in-flight capture that finishes after a quick return.
const previewEpochs = new Map();
let stopSharing;
export function onPreviewPaused(stop) {
  stopSharing = stop;
}

export async function previewPermission(id) {
  await ready;
  if (modes.get(id) === "paused") return null;
  const epoch = previewEpochs.get(id);
  return () => modes.get(id) !== "paused" && previewEpochs.get(id) === epoch;
}

async function setMode(id, mode) {
  if (mode) {
    modes.set(id, mode);
    if (mode === "paused") {
      previewEpochs.set(id, Symbol());
      stopSharing?.(id);
    }
    await chrome.storage.session.set({ [key(id)]: mode });
  } else if (modes.delete(id)) await chrome.storage.session.remove(key(id));
}

globalThis.chrome?.runtime?.onMessage?.addListener((message, sender, reply) => {
  if (message?.type !== "fleet-handoff" || sender.frameId !== 0 || !sender.tab) return;
  ready.then(() => setMode(sender.tab.id, message.pause ? "paused" : "review"))
    .then(() => reply(true), () => reply(false));
  return true;
});

export function forgetHandoff(id) {
  previewEpochs.delete(id);
  void ready.then(() => setMode(id, null));
}

export async function assertControl(id) {
  await ready;
  if (modes.get(id) === "paused") throw new Error("human_in_control: Wait for the person to return this tab.");
  if (modes.get(id) === "review") throw new Error("handoff_review_required: Observe this tab and verify edits and the last save before acting.");
}

export async function reviewComplete(id) {
  if (modes.get(id) === "review") await setMode(id, null);
}

export async function syncHandoff(id, controlled = true) {
  await ready;
  const mode = modes.get(id);
  if ((!controlled && !mode) || !chrome.scripting?.executeScript) return;
  await chrome.scripting.executeScript({
    target: { tabId: id }, func: installHandoff,
    args: [mode ?? "active", chrome.i18n?.getUILanguage().startsWith("ko") ?? false],
  }).catch(() => {});
}

// Executed in the extension's isolated world. Field values never leave this document.
function installHandoff(mode, ko) {
  ko ||= navigator.language.startsWith("ko");
  if (window.__fleetHandoff) return window.__fleetHandoff.render(mode);
  // An extension update leaves its old bar behind without a working script.
  document.querySelectorAll("[data-fleet-chrome-overlay]:not([id])").forEach(stale => stale.remove());
  const host = document.createElement("div");
  host.dataset.fleetChromeOverlay = "true";
  host.style.cssText = "all:initial;position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:96vw;width:max-content;pointer-events:none";
  const root = host.attachShadow({ mode: "closed" });
  const bar = document.createElement("div");
  bar.style.cssText = "pointer-events:auto;display:flex;align-items:center;gap:14px;padding:8px 10px 8px 16px;border:1px solid #c6dfe0;background:#f6fafa;color:#006b72;font:600 14px/1.4 system-ui;border-radius:12px;box-shadow:0 3px 12px #001a2426;color-scheme:light";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const button = document.createElement("button");
  button.style.cssText = "pointer-events:auto;cursor:pointer;border:1px solid #bad2d4;border-radius:7px;padding:6px 10px;background:white;color:#154149;font:inherit;white-space:nowrap";
  bar.append(status, button);
  root.append(bar);
  const label = (kr, en) => ko ? kr : en;
  let current, pending = false;
  // CDP input is as trusted as a person's. Cut only the point the agent is aiming at
  // out of the bar, so its input reaches the page while the rest stays clickable.
  function aim() {
    host.style.clipPath = "";
    if (current === "paused" || !window.__fleetAim) return;
    const { x, y } = window.__fleetAim;
    const rect = host.getBoundingClientRect();
    if (x < rect.left - 1 || x > rect.right + 1 || y < rect.top - 1 || y > rect.bottom + 1) return;
    // Percentages follow page zoom. The outer ring keeps the shadow.
    const at = (dx, dy) => `${(x + dx - rect.left) / rect.width * 100}% ${(y + dy - rect.top) / rect.height * 100}%`;
    const ring = "-99px -99px,calc(100% + 99px) -99px,calc(100% + 99px) calc(100% + 99px),-99px calc(100% + 99px),-99px -99px";
    host.style.clipPath = `polygon(evenodd,${ring},${at(-1, -1)},${at(1, -1)},${at(1, 1)},${at(-1, 1)},${at(-1, -1)})`;
  }
  // Only a person's pointer moves on the bar. Close the hole unless agent input is in flight.
  bar.onpointermove = () => {
    if (!window.__fleetAim || window.__fleetAim.busy) return;
    window.__fleetAim = null;
    aim();
  };
  // Agent keys skip the button. Restore it even if the worker stops midway.
  let tabStop;
  function skipButton(skip) {
    clearTimeout(tabStop);
    button.tabIndex = skip ? -1 : 0;
    if (skip) tabStop = setTimeout(skipButton, 1000, false);
  }
  function render(next) {
    if (pending) return;
    if (!host.isConnected) document.documentElement.append(host);
    if (current === next) return;
    current = next;
    const paused = current === "paused";
    status.textContent = paused ? label("사람 차례 · AI 입력 중지", "Your turn · AI input paused")
      : current === "review" ? label("AI 대기 · 수정 내용 확인 필요", "Control returned · Review needed")
      : current === "conflict" ? label("입력 보류 · 편집 중", "Input held · Field edited")
      : label("AI 조작 중", "AI in control");
    button.textContent = paused ? label("돌려주기", "Return to AI") : label("직접 하기", "Take over");
    aim();
  }
  async function toggle(event) {
    if (!event.isTrusted || pending) return;
    event.stopPropagation();
    const pause = current !== "paused";
    pending = true;
    try {
      const ok = await chrome.runtime.sendMessage({ type: "fleet-handoff", pause });
      pending = false;
      if (ok) render(pause ? "paused" : "review");
    } catch {
      status.textContent = label("연결을 확인해 주세요", "Check the connection");
    } finally { pending = false; }
  }
  // Agent input during a person's press can swallow the click, so act on the press.
  // A keyboard click has no press and reports detail 0.
  button.onmousedown = event => { if (event.button === 0) void toggle(event); };
  button.onclick = event => { if (event.detail === 0) void toggle(event); };

  let focused = document.activeElement;
  const values = new WeakMap();
  const dirty = new WeakSet();
  const value = el => {
    if (el.type === "password") return null;
    if (el.type === "checkbox" || el.type === "radio") return el.checked;
    return el.isContentEditable ? el.textContent : el.value;
  };
  function remember(el) {
    if (!el) return;
    values.set(el, value(el));
    dirty.delete(el);
    if (el === document.activeElement) focused = el;
  }
  const edited = event => {
    if (event.isTrusted) dirty.add(event.composedPath()[0]);
  };
  document.addEventListener("input", edited, true);
  document.querySelectorAll("input,textarea,select,[contenteditable]").forEach(remember);
  window.__fleetHandoff = {
    render, remember, aim,
    // A click or Tab can focus an edited field without observing its contents.
    trackFocus(afterKey = false) {
      if (afterKey) skipButton(false);
      const el = document.activeElement;
      if (afterKey && el === focused) remember(el);
      else focused = el;
    },
    check(el, keyboard = false) {
      if (pending || current === "paused" || current === "review") return "human_in_control: Wait for handoff and observe again.";
      if ((keyboard && (focused !== el || el === host)) || (el && (dirty.has(el) || (values.has(el) && values.get(el) !== value(el))))) {
        render("conflict");
        const ref = window.__fleetChromeElements?.get(el);
        return "input_changed: Observe the edited field " + (ref || "(check focus and target)") + " before typing. Preserve the person's edits.";
      }
      if (keyboard) skipButton(true);
    },
    release() {
      if (pending || current === "paused") return;
      document.removeEventListener("input", edited, true);
      host.remove();
      delete window.__fleetHandoff;
    },
  };
  render(mode);
}
