/**
 * Fleet Chrome in-page visual indicator & dedicated agent cursor.
 *
 * Mirrors Fleet Browser's ControlGuard visual assets and theme tokens:
 * - PointerGlyph SVG path (`M3.2 2.6 12.6 6.6 8.7 8.3 7 12.4z`)
 * - Edge glow, breathing border, corner accents, rotating conic beam, spectrum bands,
 *   arrival outline, expanding click ripple, and cursor press scale animation.
 *
 * Isolation & input guarantees:
 * - Rendered inside a Shadow DOM attached to a fixed root host (`all: initial`).
 * - Host and ALL descendants strictly enforce `pointer-events: none` so clicks, drags,
 *   scroll/wheel, keyboard, and IME input pass straight through to the underlying page.
 * - Uses inline CSS inside the Shadow DOM so no extra CSS file or web_accessible_resources
 *   entry is required.
 */

export const OVERLAY_HOST_ID = "__fleet_chrome_overlay_host__";
export const POINTER_GLYPH_PATH = "M3.2 2.6 12.6 6.6 8.7 8.3 7 12.4z";
export const CURSOR_TIP_X = (3.2 * 18) / 16;
export const CURSOR_TIP_Y = (2.6 * 18) / 16;

// Use the same bundled mark as the toolbar without making any extension
// resource accessible to web pages. Only the worker reads the PNG.
let mark;
async function loadMark() {
  const path = chrome.runtime.getManifest().icons["32"];
  const response = await fetch(chrome.runtime.getURL(path));
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return "data:image/png;base64," + btoa(String.fromCharCode(...bytes));
}

const RESTRICTED_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "chrome-search://",
  "chrome-untrusted://",
  "edge://",
  "devtools://",
  "view-source:",
  "about:",
  "data:",
  "javascript:",
];

const RESTRICTED_HOSTS = new Set([
  "chrome.google.com",
  "chromewebstore.google.com",
]);

/**
 * Returns true for URLs where Chrome forbids content-script / overlay injection.
 */
export function isRestrictedUrl(url) {
  if (typeof url !== "string" || url.length === 0) return true;
  const lower = url.trim().toLowerCase();
  for (const prefix of RESTRICTED_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "file:") {
      return true;
    }
    if (
      RESTRICTED_HOSTS.has(parsed.hostname) &&
      (parsed.hostname === "chromewebstore.google.com" || parsed.pathname.startsWith("/webstore"))
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

/**
 * Normalizes script injection failures into concise error codes.
 */
export function getOverlayErrorReason(err) {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/no tab with id|tab was closed/i.test(msg)) return "tab_closed";
  if (
    /cannot access|extensions gallery|chrome:\/\/|chrome-extension:\/\/|restricted/i.test(msg)
  ) {
    return "restricted_page";
  }
  return msg || "overlay_failed";
}

/**
 * Self-contained function executed inside the target page via `chrome.scripting.executeScript`.
 * Creates or updates the Shadow DOM overlay, border FX, cursor position, label, and click ripple.
 * Must NOT reference any outer module-scope variables.
 */
function injectedUpsertOverlay(payload) {
  const HOST_ID = payload.hostId;
  const GLYPH_PATH = payload.glyphPath;
  const TIP_X = payload.tipX;
  const TIP_Y = payload.tipY;

  const rootDoc = document;
  const mountTarget = rootDoc.documentElement || rootDoc.body;
  if (!mountTarget) return { ok: false, reason: "no_document_root" };

  // Register CSS custom properties once for smooth beam & ripple animation.
  try {
    if (typeof CSS !== "undefined" && typeof CSS.registerProperty === "function") {
      const registerOnce = (name, syntax, inherits, initialValue) => {
        try {
          CSS.registerProperty({ name, syntax, inherits, initialValue });
        } catch {
          // Already registered in this document.
        }
      };
      registerOnce("--fc-guard-beam", "<angle>", false, "0deg");
      registerOnce("--fc-guard-x", "<length>", true, "-400px");
      registerOnce("--fc-guard-y", "<length>", true, "-400px");
    }
  } catch {
    // Fallback gracefully if registerProperty is unavailable.
  }

  let host = rootDoc.getElementById(HOST_ID);
  let shadow = host && host.shadowRoot ? host.shadowRoot : null;

  if (!host || !shadow) {
    if (host) host.remove();
    host = rootDoc.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("data-fleet-chrome-overlay", "true");
    host.style.cssText =
      "all:initial;position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;display:block;overflow:hidden;contain:layout style size;";
    shadow = host.attachShadow({ mode: "open" });

    const style = rootDoc.createElement("style");
    style.textContent = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none !important;
  z-index: 2147483647;
  display: block;
  overflow: hidden;
  --fc-control: oklch(84% 0.068 220);
  --fc-control-bright: color-mix(in oklab, var(--fc-control) 65%, white);
  --fc-control-ink: oklch(16% 0.022 225);
  --fc-control-cursor-stroke: var(--fc-control-ink);
  --fc-control-badge-edge: oklch(16% 0.025 225 / 32%);
  --fc-rail-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --fc-guard-glow: color-mix(in oklab, var(--fc-control) 44%, transparent);
  --fc-guard-line: var(--fc-control-bright);
  --fc-guard-edge-rim: color-mix(in oklab, var(--fc-control) 16%, transparent);
  --fc-guard-edge-bloom: color-mix(in oklab, var(--fc-control) 34%, transparent);
  --fc-guard-corner-core: color-mix(in oklab, var(--fc-guard-line) 54%, transparent);
  --fc-guard-corner-wash: color-mix(in oklab, var(--fc-control) 30%, transparent);
  --fc-guard-ripple: var(--fc-control);
  --fc-guard-ripple-edge: oklch(24% 0.045 224 / 38%);
}

@media (prefers-color-scheme: light) {
  :host {
    --fc-control: oklch(48% 0.115 218);
    --fc-control-bright: color-mix(in oklab, var(--fc-control) 75%, white);
    --fc-control-ink: oklch(100% 0 0);
    --fc-control-cursor-stroke: oklch(100% 0 0);
    --fc-control-badge-edge: oklch(100% 0 0 / 28%);
    --fc-guard-glow: color-mix(in oklab, var(--fc-control) 40%, transparent);
    --fc-guard-line: var(--fc-control);
    --fc-guard-edge-rim: color-mix(in oklab, var(--fc-control) 18%, transparent);
    --fc-guard-edge-bloom: color-mix(in oklab, var(--fc-control) 28%, transparent);
    --fc-guard-corner-core: color-mix(in oklab, var(--fc-control) 46%, transparent);
    --fc-guard-corner-wash: color-mix(in oklab, var(--fc-control) 24%, transparent);
    --fc-guard-ripple: var(--fc-control);
    --fc-guard-ripple-edge: oklch(100% 0 0 / 45%);
  }
}

*, *::before, *::after {
  box-sizing: border-box;
  pointer-events: none !important;
}

.fc-guard {
  position: fixed;
  inset: 0;
  overflow: hidden;
  transition: --fc-guard-x 280ms var(--fc-rail-ease), --fc-guard-y 280ms var(--fc-rail-ease);
}

.fc-guard-fx {
  position: absolute;
  inset: 0;
  container-type: size;
  animation: fc-guard-in 500ms ease both;
}

.fc-guard-fx > * {
  position: absolute;
}

.fc-guard-edge {
  inset: 0;
  box-shadow:
    inset 0 0 0 1px var(--fc-guard-edge-rim),
    inset 0 0 10px -2px var(--fc-guard-edge-bloom),
    inset 0 0 34px -10px var(--fc-guard-glow);
  animation: fc-guard-breathe 4.8s ease-in-out infinite;
}

.fc-guard-beam {
  inset: -2px;
  padding: 5px;
  background: conic-gradient(
    from var(--fc-guard-beam, 0deg),
    transparent 0 24%,
    color-mix(in oklab, var(--fc-guard-line) 56%, transparent) 38%,
    transparent 52% 74%,
    color-mix(in oklab, var(--fc-guard-line) 56%, transparent) 88%,
    transparent 100%
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  filter: blur(3px);
  opacity: 0.78;
  animation: fc-guard-beam 7s linear infinite;
}

.fc-guard-corner {
  --fc-corner-x: 0%;
  --fc-corner-y: 0%;
  --fc-corner-dir-x: 90deg;
  --fc-corner-dir-y: 180deg;
  width: 68px;
  height: 68px;
  background:
    linear-gradient(
      var(--fc-corner-dir-x),
      var(--fc-guard-corner-core) 0%,
      color-mix(in oklab, var(--fc-guard-corner-core) 32%, transparent) 42%,
      transparent 100%
    ) var(--fc-corner-x) var(--fc-corner-y) / 42px 2px no-repeat,
    linear-gradient(
      var(--fc-corner-dir-y),
      var(--fc-guard-corner-core) 0%,
      color-mix(in oklab, var(--fc-guard-corner-core) 32%, transparent) 42%,
      transparent 100%
    ) var(--fc-corner-x) var(--fc-corner-y) / 2px 42px no-repeat,
    radial-gradient(
      ellipse 100% 100% at var(--fc-corner-x) var(--fc-corner-y),
      var(--fc-guard-corner-wash) 0%,
      color-mix(in oklab, var(--fc-guard-corner-wash) 38%, transparent) 44%,
      transparent 78%
    );
  filter: blur(0.6px);
  opacity: 0.82;
  animation: fc-guard-corner 3.2s ease-in-out infinite;
}

.fc-guard-corner.tl { left: 0; top: 0; }
.fc-guard-corner.tr { right: 0; top: 0; --fc-corner-x: 100%; --fc-corner-dir-x: 270deg; animation-delay: -0.8s; }
.fc-guard-corner.br { right: 0; bottom: 0; --fc-corner-x: 100%; --fc-corner-y: 100%; --fc-corner-dir-x: 270deg; --fc-corner-dir-y: 0deg; animation-delay: -1.6s; }
.fc-guard-corner.bl { left: 0; bottom: 0; --fc-corner-y: 100%; --fc-corner-dir-y: 0deg; animation-delay: -2.4s; }

.fc-guard-spectrum {
  --fc-tile: 560px;
  --fc-from: 0px;
  --fc-to: 560px;
  --fc-edge: 0%;
  --fc-dir: 180deg;
  --fc-depth: 7px;
  --fc-spectrum-base-alpha: 0.56;
  opacity: 0.68;
  background: linear-gradient(
    var(--fc-dir),
    color-mix(in oklab, var(--fc-control) 44%, transparent) 0%,
    color-mix(in oklab, var(--fc-control) 26%, transparent) 24%,
    color-mix(in oklab, var(--fc-control) 10%, transparent) 56%,
    transparent 100%
  );
}

.fc-guard-spectrum.b {
  --fc-tile: 390px;
  --fc-from: 390px;
  --fc-to: 0px;
  --fc-spectrum-base-alpha: 0.34;
  opacity: 0.72;
  background: radial-gradient(circle, var(--fc-guard-line) 0 1px, transparent 1.5px) 0 0 / 8px 8px;
}

.fc-guard-spectrum.b.bottom { background-position-y: calc(100% - 100cqh); }
.fc-guard-spectrum.b.right { background-position-x: calc(100% - 100cqw); }

.fc-guard-spectrum.top,
.fc-guard-spectrum.bottom {
  left: 0;
  right: 0;
  height: var(--fc-depth);
  -webkit-mask-image:
    radial-gradient(ellipse 20% 100% at 22% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 12% 58% at 58% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 16% 80% at 86% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    linear-gradient(var(--fc-dir), rgb(0 0 0 / var(--fc-spectrum-base-alpha)) 0%, rgb(0 0 0 / 18%) 22%, transparent 44%);
  mask-image:
    radial-gradient(ellipse 20% 100% at 22% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 12% 58% at 58% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 16% 80% at 86% var(--fc-edge), #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    linear-gradient(var(--fc-dir), rgb(0 0 0 / var(--fc-spectrum-base-alpha)) 0%, rgb(0 0 0 / 18%) 22%, transparent 44%);
  -webkit-mask-size: var(--fc-tile) 100%, var(--fc-tile) 100%, var(--fc-tile) 100%, auto;
  mask-size: var(--fc-tile) 100%, var(--fc-tile) 100%, var(--fc-tile) 100%, auto;
  -webkit-mask-repeat: repeat-x, repeat-x, repeat-x, no-repeat;
  mask-repeat: repeat-x, repeat-x, repeat-x, no-repeat;
  animation: fc-guard-spectrum-x 9s linear infinite, fc-guard-spectrum-rise 2.8s ease-in-out infinite alternate;
}

.fc-guard-spectrum.top { top: 0; }
.fc-guard-spectrum.bottom { bottom: 0; --fc-edge: 100%; --fc-dir: 0deg; animation-delay: -3s, -1.1s; }

.fc-guard-spectrum.left,
.fc-guard-spectrum.right {
  top: 0;
  bottom: 0;
  width: var(--fc-depth);
  --fc-dir: 90deg;
  -webkit-mask-image:
    radial-gradient(ellipse 100% 20% at var(--fc-edge) 22%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 58% 12% at var(--fc-edge) 58%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 80% 16% at var(--fc-edge) 86%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    linear-gradient(var(--fc-dir), rgb(0 0 0 / var(--fc-spectrum-base-alpha)) 0%, rgb(0 0 0 / 18%) 22%, transparent 44%);
  mask-image:
    radial-gradient(ellipse 100% 20% at var(--fc-edge) 22%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 58% 12% at var(--fc-edge) 58%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    radial-gradient(ellipse 80% 16% at var(--fc-edge) 86%, #000 6%, rgb(0 0 0 / 56%) 46%, transparent 100%),
    linear-gradient(var(--fc-dir), rgb(0 0 0 / var(--fc-spectrum-base-alpha)) 0%, rgb(0 0 0 / 18%) 22%, transparent 44%);
  -webkit-mask-size: 100% var(--fc-tile), 100% var(--fc-tile), 100% var(--fc-tile), auto;
  mask-size: 100% var(--fc-tile), 100% var(--fc-tile), 100% var(--fc-tile), auto;
  -webkit-mask-repeat: repeat-y, repeat-y, repeat-y, no-repeat;
  mask-repeat: repeat-y, repeat-y, repeat-y, no-repeat;
  animation: fc-guard-spectrum-y 9s linear infinite, fc-guard-spectrum-side 2.8s ease-in-out infinite alternate;
  animation-delay: -5s, -0.6s;
}

.fc-guard-spectrum.left { left: 0; }
.fc-guard-spectrum.right { right: 0; --fc-edge: 100%; --fc-dir: 270deg; animation-delay: -1.5s, -1.7s; }
.fc-guard-spectrum.b.top,
.fc-guard-spectrum.b.bottom,
.fc-guard-spectrum.b.left,
.fc-guard-spectrum.b.right {
  animation-duration: 6.5s, 2.1s;
}

.fc-guard-arrival {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid var(--fc-control);
  border-radius: 6px;
}

.fc-guard-ripple {
  left: var(--fc-guard-x, -400px);
  top: var(--fc-guard-y, -400px);
  width: 0;
  height: 0;
}

.fc-guard-ripple::before,
.fc-guard-ripple::after {
  content: "";
  position: absolute;
  left: -8px;
  top: -8px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid var(--fc-guard-ripple);
  box-shadow: 0 0 0 1px var(--fc-guard-ripple-edge), 0 0 8px var(--fc-guard-glow);
  opacity: 0;
}

.fc-guard-ripple.is-go::before { animation: fc-guard-ripple 620ms ease-out; }
.fc-guard-ripple.is-go::after { animation: fc-guard-ripple 620ms ease-out 140ms; }

.fc-guard-cursor {
  position: absolute;
  left: 0;
  top: 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  opacity: 0;
  will-change: transform;
}

.fc-guard-cursor.is-shown {
  opacity: 1;
}

.fc-guard-cursor.is-placed {
  transition: transform 280ms var(--fc-rail-ease);
}

.fc-guard-cursor svg {
  flex: none;
  width: 18px;
  height: 18px;
  fill: var(--fc-control);
  stroke: var(--fc-control-cursor-stroke);
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
  filter: drop-shadow(0 1px 2px oklch(0% 0 0 / 45%)) drop-shadow(0 0 6px var(--fc-guard-glow));
  transform-origin: 20% 16%;
}

.fc-guard-cursor.is-click svg {
  animation: fc-guard-click 320ms ease-out;
}

.fc-guard-cursor-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--fc-control);
  color: var(--fc-control-ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  box-shadow:
    0 0 0 1px var(--fc-control-badge-edge),
    0 2px 6px oklch(0% 0 0 / 24%),
    0 0 12px -2px var(--fc-guard-glow);
}

.fc-guard-cursor-label img {
  flex: none;
  width: 14px;
  height: 14px;
}

.fc-guard-cursor-label span {
  overflow: hidden;
  text-overflow: ellipsis;
}

@keyframes fc-guard-beam { to { --fc-guard-beam: 360deg; } }
@keyframes fc-guard-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes fc-guard-breathe { 0%, 100% { opacity: 0.72; } 50% { opacity: 1; } }
@keyframes fc-guard-corner { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.95; } }
@keyframes fc-guard-ripple { from { transform: scale(0.6); opacity: 0.9; } to { transform: scale(5.5); opacity: 0; } }
@keyframes fc-guard-click { 0% { transform: scale(1); } 40% { transform: scale(0.78); } 100% { transform: scale(1); } }
@keyframes fc-guard-spectrum-x {
  from { -webkit-mask-position: var(--fc-from) 0, var(--fc-from) 0, var(--fc-from) 0, 0 0; mask-position: var(--fc-from) 0, var(--fc-from) 0, var(--fc-from) 0, 0 0; }
  to { -webkit-mask-position: var(--fc-to) 0, var(--fc-to) 0, var(--fc-to) 0, 0 0; mask-position: var(--fc-to) 0, var(--fc-to) 0, var(--fc-to) 0, 0 0; }
}
@keyframes fc-guard-spectrum-y {
  from { -webkit-mask-position: 0 var(--fc-from), 0 var(--fc-from), 0 var(--fc-from), 0 0; mask-position: 0 var(--fc-from), 0 var(--fc-from), 0 var(--fc-from), 0 0; }
  to { -webkit-mask-position: 0 var(--fc-to), 0 var(--fc-to), 0 var(--fc-to), 0 0; mask-position: 0 var(--fc-to), 0 var(--fc-to), 0 var(--fc-to), 0 0; }
}
@keyframes fc-guard-spectrum-rise { from { height: calc(var(--fc-depth) * 0.62); } to { height: calc(var(--fc-depth) * 1.16); } }
@keyframes fc-guard-spectrum-side { from { width: calc(var(--fc-depth) * 0.62); } to { width: calc(var(--fc-depth) * 1.16); } }
@media (prefers-reduced-motion: reduce) {
  .fc-guard-fx, .fc-guard-fx > *, .fc-guard-cursor, .fc-guard-cursor svg {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}
`;
    shadow.appendChild(style);

    const guard = rootDoc.createElement("div");
    guard.className = "fc-guard";

    const fx = rootDoc.createElement("div");
    fx.className = "fc-guard-fx";

    for (const side of ["top", "bottom", "left", "right"]) {
      const a = rootDoc.createElement("div");
      a.className = `fc-guard-spectrum ${side}`;
      fx.appendChild(a);
    }
    for (const side of ["top", "bottom", "left", "right"]) {
      const b = rootDoc.createElement("div");
      b.className = `fc-guard-spectrum ${side} b`;
      fx.appendChild(b);
    }

    const edge = rootDoc.createElement("div");
    edge.className = "fc-guard-edge";
    const beam = rootDoc.createElement("div");
    beam.className = "fc-guard-beam";
    fx.append(edge, beam);

    for (const corner of ["tl", "tr", "br", "bl"]) {
      const c = rootDoc.createElement("div");
      c.className = `fc-guard-corner ${corner}`;
      fx.appendChild(c);
    }

    const ripple = rootDoc.createElement("div");
    ripple.className = "fc-guard-ripple";
    fx.appendChild(ripple);

    const cursor = rootDoc.createElement("div");
    cursor.className = "fc-guard-cursor";
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = rootDoc.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const path = rootDoc.createElementNS(svgNS, "path");
    path.setAttribute("d", GLYPH_PATH);
    svg.appendChild(path);

    const label = rootDoc.createElement("span");
    label.className = "fc-guard-cursor-label";
    if (payload.mark) {
      const icon = rootDoc.createElement("img");
      icon.alt = "";
      icon.src = payload.mark;
      label.appendChild(icon);
    }
    label.appendChild(rootDoc.createElement("span"));
    cursor.append(svg);

    guard.append(fx, cursor, label);
    shadow.appendChild(guard);
    mountTarget.appendChild(host);

    // The click can jump synchronously before the worker sends the cursor,
    // or start a smooth scroll that finishes after that message.
    let origin = scrollY;
    let jumped = false;
    let arrivalY;
    const clearArrival = () => guard.querySelector(".fc-guard-arrival")?.remove();
    const moved = () => Math.abs(scrollY - origin) >= innerHeight / 2;
    function arrive() {
      jumped = true;
      origin = scrollY;
      cursor.classList.remove("is-shown", "is-click", "is-placed");
      ripple.classList.remove("is-go");
      clearArrival();
      const heading = rootDoc.querySelector(":target:is(h1,h2,h3,h4,h5,h6,[role=heading])");
      if (!heading) return;
      const range = rootDoc.createRange();
      range.selectNodeContents(heading);
      const rect = range.getBoundingClientRect();
      if (!rect.width || rect.bottom <= 0 || rect.top >= innerHeight) return;
      const outline = rootDoc.createElement("div");
      outline.className = "fc-guard-arrival";
      Object.assign(outline.style, {
        left: Math.max(0, rect.left - 6) + "px", top: Math.max(0, rect.top - 3) + "px",
        width: rect.width + 12 + "px", height: rect.height + 6 + "px",
      });
      arrivalY = scrollY;
      guard.append(outline);
      setTimeout(() => outline.remove(), 1800);
    }
    const onScroll = () => {
      if (arrivalY !== scrollY) clearArrival();
      if (moved()) cursor.classList.remove("is-shown");
    };
    const onEnd = () => { if (moved()) arrive(); };
    rootDoc.addEventListener("scroll", onScroll);
    rootDoc.addEventListener("scrollend", onEnd);
    host.disposeOverlay = () => {
      rootDoc.removeEventListener("scroll", onScroll);
      rootDoc.removeEventListener("scrollend", onEnd);
    };
    host.beginAction = () => { origin = scrollY; jumped = false; };
    host.didJump = () => {
      if (moved()) arrive();
      return jumped;
    };
  }

  const guardEl = shadow.querySelector(".fc-guard");
  const cursorEl = shadow.querySelector(".fc-guard-cursor");
  const labelEl = shadow.querySelector(".fc-guard-cursor-label span");
  const rippleEl = shadow.querySelector(".fc-guard-ripple");

  if (payload.x === null) host.beginAction?.();
  if (guardEl && typeof payload.label === "string") {
    if (labelEl) labelEl.textContent = payload.label;
  }

  if (
    guardEl &&
    cursorEl &&
    typeof payload.x === "number" &&
    Number.isFinite(payload.x) &&
    typeof payload.y === "number" &&
    Number.isFinite(payload.y) &&
    !host.didJump?.()
  ) {
    const x = payload.x;
    const y = payload.y;
    const wasShown = cursorEl.classList.contains("is-shown");
    guardEl.style.setProperty("--fc-guard-x", `${x}px`);
    guardEl.style.setProperty("--fc-guard-y", `${y}px`);
    cursorEl.classList.add("is-shown");
    cursorEl.style.transform = `translate(${x - TIP_X}px, ${y - TIP_Y}px)`;
    if (!wasShown) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => cursorEl.classList.add("is-placed"));
      } else {
        cursorEl.classList.add("is-placed");
      }
    }

    if (payload.kind === "click") {
      cursorEl.classList.remove("is-click");
      if (rippleEl) rippleEl.classList.remove("is-go");
      // Force reflow so rapid consecutive clicks restart the animations cleanly.
      void cursorEl.offsetWidth;
      cursorEl.classList.add("is-click");
      if (rippleEl) {
        void rippleEl.offsetWidth;
        rippleEl.classList.add("is-go");
      }
    }
  }

  return { ok: true };
}

/**
 * Self-contained function executed inside the target page to remove the overlay host.
 */
function injectedRemoveOverlay(hostId) {
  window.__fleetHandoff?.release();
  const host = document.getElementById(hostId);
  if (host) {
    host.disposeOverlay?.();
    host.remove();
    return { removed: true };
  }
  return { removed: false };
}

/**
 * Injects or updates the Fleet Chrome overlay and cursor on the given Chrome tab.
 * Returns `{ active: true }` or `{ active: false, reason }`. Never throws on restricted pages.
 */
export async function syncOverlay(tabId, options = {}) {
  const { url, x, y, kind, label } = options;
  if (url !== undefined && isRestrictedUrl(url)) {
    return { active: false, reason: "restricted_page" };
  }
  if (!globalThis.chrome?.scripting?.executeScript) {
    return { active: false, reason: "scripting_unavailable" };
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: injectedUpsertOverlay,
      args: [
        {
          hostId: OVERLAY_HOST_ID,
          mark: await (mark ??= loadMark().catch(() => null)),
          glyphPath: POINTER_GLYPH_PATH,
          tipX: CURSOR_TIP_X,
          tipY: CURSOR_TIP_Y,
          x: typeof x === "number" && Number.isFinite(x) ? x : null,
          y: typeof y === "number" && Number.isFinite(y) ? y : null,
          kind: kind === "click" ? "click" : "move",
          label: typeof label === "string" ? label : undefined,
        },
      ],
    });
    const first = Array.isArray(results) ? results[0]?.result : null;
    if (first && first.ok === false) {
      return { active: false, reason: first.reason || "overlay_failed" };
    }
    return { active: true };
  } catch (err) {
    return { active: false, reason: getOverlayErrorReason(err) };
  }
}

/**
 * Removes the Fleet Chrome overlay from the given Chrome tab.
 * Safe to call on closed or restricted tabs.
 */
export async function removeOverlay(tabId) {
  if (!globalThis.chrome?.scripting?.executeScript) {
    return { removed: false };
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: injectedRemoveOverlay,
      args: [OVERLAY_HOST_ID],
    });
    return { removed: Boolean(results?.[0]?.result?.removed) };
  } catch {
    return { removed: false };
  }
}
