import { readDesktopEntryFonts, type DesktopEntryFonts } from "@fleet-console/protocol/desktop";
import type { WebContents } from "electron";
import { DESKTOP_BRAND_MARK_ATTRIBUTE, DESKTOP_BRAND_READY_ATTRIBUTE, DESKTOP_BRAND_WORDMARK_ATTRIBUTE, readDesktopBrandTarget, type DesktopBrandTarget } from "@fleet-console/protocol/desktop/brand";

/**
 * 진입 화면은 한 줄 상태만 말한다. busy는 진행 중, done은 넘겨줄 준비, warning은 멈추지 않고
 * 이어 가는 경고, failed는 첫 설치 실패처럼 여기서 멈춘 상태다.
 */
export type EntryTone = "busy" | "done" | "warning" | "failed";

/**
 * 종료 인사 — 넘겨주기의 역재생. veiled는 투명한 판 위에서 마크가 Console의 실측 브랜드 자리에 앉은
 * 모습(전환 없이 곧바로), shown은 바탕이 차오르며 마크와 워드마크가 가운데로 돌아온 모습이다.
 */
export type EntryFarewell = "veiled" | "shown";

/**
 * 사용자가 Console에서 고른 테마의 색. Console이 테마 스냅샷에 실어 보내고(desktop-theme-sync),
 * 진입 화면과 종료 인사는 이 값으로 기본 판(entry.css의 다크)을 덮는다. 모르면 기본 판 그대로다.
 */
export interface EntryPalette {
  readonly scheme: "dark" | "light";
  /** 창과 Console 뷰의 네이티브 바탕. Electron이 읽을 수 있는 #rrggbb. */
  readonly canvas: string;
  readonly tokens: Readonly<Record<EntryPaletteToken, string>>;
  readonly fonts?: DesktopEntryFonts;
  /** 브라우저 크롬이 쓰는 Console 토큰의 이 테마 실제 값 — 진입 화면은 쓰지 않는다. 모르는 Console 이면 없다. */
  readonly browser?: Readonly<Record<string, string>>;
}

export const BROWSER_PALETTE_TOKENS = [
  "ink-abyss", "canvas-abyss", "ink-deep", "ink-veil", "ink-rim", "ink-fog", "ink-muted", "ink-spectral", "ink-pearl",
  "hairline", "hairline-strong", "popover-face", "id-crimson", "id-cerulean", "id-moss",
  "agent-control-badge", "agent-control-badge-ink", "aurora", "coral", "positive", "text-on-brass",
] as const;

export const ENTRY_PALETTE_TOKENS = [
  "ink-abyss", "ink-deep", "ink-veil", "ink-rim", "ink-fog", "ink-muted", "ink-spectral", "ink-pearl",
  "brass", "aurora", "positive", "coral", "hairline", "hairline-strong",
] as const;

export type EntryPaletteToken = (typeof ENTRY_PALETTE_TOKENS)[number];

const PALETTE_CANVAS = /^#[\da-f]{6}$/i;
// 렌더러의 CSS 변수로 그대로 들어가는 값이다 — 색 하나 외의 어떤 문법도 통과시키지 않는다.
const PALETTE_COLOR = /^(?:#[\da-f]{6}|oklch\(\d{1,3}(?:\.\d{1,4})?% \d(?:\.\d{1,4})? \d{1,3}(?:\.\d{1,4})?\))$/i;

/**
 * 밖에서 온 팔레트(Console 스냅샷, 지난 실행의 기억)를 받아들일 모양으로 거른다. 아는 토큰이 하나라도
 * 빠지거나 형식이 어긋나면 통째로 버린다 — 절반만 바뀐 판보다 기본 판이 낫다. 모르는 토큰은 무시한다.
 */
export function readEntryPalette(value: unknown): EntryPalette | null {
  if (!isRecord(value) || (value.scheme !== "dark" && value.scheme !== "light")) return null;
  if (typeof value.canvas !== "string" || !PALETTE_CANVAS.test(value.canvas) || !isRecord(value.tokens)) return null;
  const tokens: Partial<Record<EntryPaletteToken, string>> = {};
  for (const token of ENTRY_PALETTE_TOKENS) {
    const color = value.tokens[token];
    if (typeof color !== "string" || !PALETTE_COLOR.test(color)) return null;
    tokens[token] = color;
  }
  const fonts = readDesktopEntryFonts(value.fonts);
  const browser = readBrowserTokens(value.browser);
  return { scheme: value.scheme, canvas: value.canvas, tokens: tokens as Record<EntryPaletteToken, string>, ...(fonts ? { fonts } : {}), ...(browser ? { browser } : {}) };
}

/** 크롬 토큰은 모두 있을 때만 받는다 — 절반만 바뀐 판보다 크롬의 기본 판이 낫다. 알 수 없는 토큰은 무시한다. */
function readBrowserTokens(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const tokens: Record<string, string> = {};
  for (const token of BROWSER_PALETTE_TOKENS) {
    const color = value[token];
    if (typeof color !== "string" || !PALETTE_COLOR.test(color)) return null;
    tokens[token] = color;
  }
  return tokens;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 넘겨주기·종료 인사의 도착 자리를 Console 배율에 맞추는 두 배율. page는 진입 화면 문서 자신의 배율, console은
 * 넘겨받을(또는 떠나는) Console 문서의 배율이다. 맨 위 줄·글리프·간격은 Console CSS px라 console/page 비로 키우고,
 * macOS 신호등 예약(76 DIP)은 네이티브라 page 배율로만 나눈다. 모르면 둘 다 1로 본다(PR #1901의 배율 1 좌표).
 */
export interface EntryZoom {
  readonly page: number;
  readonly console: number;
}

export interface EntryPageSnapshot {
  readonly platform: string;
  readonly lang: "ko" | "en";
  readonly dev: boolean;
  readonly tagline: string;
  readonly tone: EntryTone;
  readonly title: string;
  readonly detail?: string;
  /** 실패·필수 업데이트 대기 상태에서 표시할 단일 회복 단추 문구(예: "다시 시도"). 없으면 숨긴다. */
  readonly actionLabel?: string;
  /** 0–100이면 채운 막대, "indeterminate"면 흐르는 막대, 없으면 막대를 숨긴다. */
  readonly progress?: number | "indeterminate";
  /** "Desktop 0.13.4 · Console 1.107.0" — 아는 버전만 담는다. */
  readonly versions: string;
  /** true면 마크와 워드마크가 실측 닻(없으면 옛 상단 자리)으로 줄어들고 나머지는 사라진다. */
  readonly handoff?: boolean;
  readonly farewell?: EntryFarewell;
  readonly palette?: EntryPalette;
  readonly zoom?: EntryZoom;
  /** 공개 Console 닻의 실측 CSS px. 진입 렌더러에서 console/page 배율로 바꾼다. */
  readonly brandTarget?: DesktopBrandTarget;
}

export interface EntryPageWebContents {
  executeJavaScript(code: string): Promise<unknown>;
}

/** 공개 DOM 닻만 읽는다. 구버전·닻 없는 화면·멈춘 렌더러는 상한 뒤 기존 전환으로 넘긴다. */
export async function measureBrandTarget(contents: EntryPageWebContents, waitMs = 2_000): Promise<DesktopBrandTarget | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const script = `new Promise((resolve) => {
    const until = performance.now() + ${waitMs};
    let previous = "";
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0 || getComputedStyle(element).visibility === "hidden") return null;
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    };
    const measure = () => {
      if (document.documentElement.hasAttribute(${JSON.stringify(DESKTOP_BRAND_READY_ATTRIBUTE)}) && document.fonts.status === "loaded") {
        const mark = rect(document.querySelector(${JSON.stringify(`[${DESKTOP_BRAND_MARK_ATTRIBUTE}]`)}));
        const word = document.querySelector(${JSON.stringify(`[${DESKTOP_BRAND_WORDMARK_ATTRIBUTE}]`)});
        const box = rect(word);
        const target = mark ? { mark, wordmark: box ? { ...box, fontSize: parseFloat(getComputedStyle(word).fontSize) } : null } : null;
        const key = JSON.stringify(target);
        if (target && key === previous) return resolve(target);
        previous = key;
      }
      if (performance.now() >= until) return resolve(null);
      setTimeout(measure, 34);
    };
    measure();
  })`;
  try {
    const value = await Promise.race([
      contents.executeJavaScript(script),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs + 100); }),
    ]);
    return readDesktopBrandTarget(value) ?? undefined;
  } catch { return undefined; }
  finally { if (timer) clearTimeout(timer); }
}

// 진입 HTML은 CSP로 스크립트를 막는다. 이 렌더러는 main이 executeJavaScript로 들여보내는 유일한
// 코드이며, 스냅샷의 글자는 textContent로만 들어간다 — 마크업으로 해석되는 경로를 두지 않는다.
const ENTRY_RENDERER = String.raw`(() => {
  const snapshot = __ENTRY_SNAPSHOT__;
  const root = document.documentElement;
  const byId = (id) => document.getElementById(id);
  const title = byId("status-title");
  const pct = byId("status-pct");
  const detail = byId("detail");
  const bar = byId("bar");
  const fill = byId("bar-fill");
  const versions = byId("versions");
  const devTag = byId("dev-tag");
  const retry = byId("retry-button");
  if (!title || !detail || !bar || !fill || !versions || !devTag) return;
  root.setAttribute("lang", snapshot.lang);
  root.setAttribute("data-platform", snapshot.platform);
  root.setAttribute("data-tone", snapshot.tone);
  // 팔레트가 없으면 기본 판으로 돌아간다 — 앞서 칠한 테마를 남겨 두면 창 바탕·종료 인사와 어긋난다.
  root.removeAttribute("style");
  root.removeAttribute("data-scheme");
  if (snapshot.palette) {
    // CSP가 style 속성은 막아도 CSSOM은 허용한다. 키와 값은 main이 readEntryPalette로 거른 것뿐이다.
    root.setAttribute("data-scheme", snapshot.palette.scheme);
    for (const [token, color] of Object.entries(snapshot.palette.tokens)) root.style.setProperty("--" + token, color);
    if (snapshot.palette.fonts) for (const [axis, font] of Object.entries(snapshot.palette.fonts)) {
      root.style.setProperty("--font-" + axis, font.family);
      root.style.setProperty("--font-" + axis + "-size", font.size + "px");
    }
  }
  // 배율도 앞의 style 초기화로 함께 걷힌다 — 모르면 entry.css 기본값(1)이 배율 1 좌표를 그린다.
  if (snapshot.zoom) {
    root.style.setProperty("--entry-page-zoom", String(snapshot.zoom.page));
    root.style.setProperty("--handoff-scale", String(snapshot.zoom.console / snapshot.zoom.page));
  }
  root.classList.toggle("has-brand-target", !!snapshot.brandTarget);
  root.classList.toggle("has-mark-only-target", !!snapshot.brandTarget && !snapshot.brandTarget.wordmark);
  if (snapshot.brandTarget) {
    const factor = snapshot.zoom ? snapshot.zoom.console / snapshot.zoom.page : 1;
    for (const [name, box] of [["mark", snapshot.brandTarget.mark], ["word", snapshot.brandTarget.wordmark]]) {
      if (!box) continue;
      for (const key of ["left", "top", "width", "height"]) root.style.setProperty("--target-" + name + "-" + key, box[key] * factor + "px");
      if (name === "word") root.style.setProperty("--target-word-font-size", box.fontSize * factor + "px");
    }
  }
  title.textContent = snapshot.title;
  const progress = snapshot.progress;
  if (pct) pct.textContent = typeof progress === "number" && progress > 0 && progress < 100 ? "· " + Math.round(progress) + "%" : "";
  detail.textContent = snapshot.detail || "";
  if (retry) {
    const hasAction = typeof snapshot.actionLabel === "string" && snapshot.actionLabel.length > 0 && !snapshot.handoff && !snapshot.farewell;
    retry.hidden = !hasAction;
    retry.disabled = !hasAction;
    retry.textContent = hasAction ? snapshot.actionLabel : "";
  }
  versions.textContent = snapshot.versions;
  devTag.classList.toggle("is-visible", snapshot.dev);
  root.classList.toggle("is-dev", snapshot.dev);
  bar.classList.toggle("is-visible", progress !== undefined);
  bar.classList.toggle("is-indeterminate", progress === "indeterminate");
  // CSSOM으로 폭을 지정해 CSP style-src 'self' 아래에서도 인라인 style 속성 위반이 나지 않게 한다.
  fill.style.width = typeof progress === "number" ? progress + "%" : "";
  if (snapshot.handoff) root.classList.add("is-handoff");
  if (snapshot.farewell === "veiled") {
    // 중앙 브랜드와 바탕을 숨긴 상태로 확정한 뒤 페이드 전환을 되살린다.
    root.classList.add("is-instant", "is-handoff", "is-veiled", "is-farewell");
    void root.offsetWidth;
    root.classList.remove("is-instant");
  }
  if (snapshot.farewell === "shown") root.classList.remove("is-handoff", "is-veiled");
})();`;

export async function pushEntrySnapshot(contents: EntryPageWebContents | WebContents, snapshot: EntryPageSnapshot): Promise<void> {
  await contents.executeJavaScript(createEntrySnapshotScript(snapshot));
}

/**
 * 진입 화면의 단일 회복 단추(`#retry-button`) 클릭을 기다린다.
 * 프리로드·IPC 브리지·CSP 완화 없이 main 주도 `executeJavaScript`만으로 클릭 한 번을 받는다.
 * 창이 닫히거나 렌더러가 내려가면 `false`로 끝난다.
 */
export async function waitForEntryAction(contents: EntryPageWebContents | WebContents): Promise<boolean> {
  const script = `new Promise((resolve) => {
    const button = document.getElementById("retry-button");
    if (!button || button.hidden) return resolve(false);
    const onClick = () => {
      button.disabled = true;
      resolve(true);
    };
    button.addEventListener("click", onClick, { once: true });
    button.focus();
  })`;
  try {
    return await contents.executeJavaScript(script) === true;
  } catch {
    return false;
  }
}

export interface StartupConsoleChoiceOptions {
  readonly switching?: boolean;
  readonly lang: "ko" | "en";
  /** 사람이 등록한 WSL 배포판 이름. 반환 인덱스는 이 배열 기준이다. */
  readonly distros: readonly string[];
  /** missing: 기억한 배포판이 사라짐, failed: 기억한 WSL Console 시작 실패. */
  readonly reason?: "missing" | "failed";
}

/** 이 컴퓨터(내장 Console)를 고른 값. 배포판은 0부터의 인덱스다. */
export const STARTUP_CHOICE_THIS_COMPUTER = -1;

const STARTUP_CHOICE_COPY = {
  ko: {
    title: "어디에서 시작할까요?",
    switchTitle: "어느 Console로 전환할까요?",
    cancel: "취소",
    local: "이 컴퓨터",
    localHint: "Windows에서 바로 시작합니다",
    wsl: "WSL",
    wslHint: "꺼져 있으면 지금 함께 시작합니다",
    note: "고른 곳을 기억해 다음 실행부터 바로 이어갑니다. WSL을 고르면 다음 실행에도 배포판을 자동으로 시작합니다.",
    listLabel: "시작할 곳",
    missing: "지난번에 고른 WSL 배포판을 찾을 수 없어요. 다시 골라 주세요.",
    failed: "지난번에 고른 WSL Console을 시작하지 못했어요. 다시 고르거나 이 컴퓨터로 시작할 수 있어요.",
  },
  en: {
    title: "Where should Fleet start?",
    switchTitle: "Which Console should open?",
    cancel: "Cancel",
    local: "This computer",
    localHint: "Starts directly on Windows",
    wsl: "WSL",
    wslHint: "Starts the distribution now if it is stopped",
    note: "Your choice is remembered for the next launch. Choosing WSL also starts that distribution automatically on later launches.",
    listLabel: "Start on",
    missing: "The WSL distribution you chose last time is no longer registered. Choose again.",
    failed: "The WSL Console you chose last time could not start. Choose again, or start on this computer.",
  },
} as const;

// 선택 화면도 main이 들여보내는 코드뿐이다. 배포판 이름과 문구는 textContent로만 들어가고, 고른 뒤에는
// 목록을 비우고 직전 스냅샷 화면(.entry-stage)을 그대로 되살린다. 다시 부르면 앞선 대기는 null로 끝난다.
const STARTUP_CHOICE_RENDERER = String.raw`new Promise((resolve) => {
  const data = __STARTUP_CHOICE__;
  const root = document.documentElement;
  const byId = (id) => document.getElementById(id);
  const panel = byId("startup-choice");
  const title = byId("startup-choice-title");
  const reason = byId("startup-choice-reason");
  const list = byId("startup-choice-list");
  const note = byId("startup-choice-note");
  if (!panel || !title || !reason || !list || !note) return resolve(null);
  const pending = window.__fleetStartupChoiceSettle;
  if (typeof pending === "function") pending(null);
  let settled = false;
  const settle = (value) => {
    if (settled) return;
    settled = true;
    if (window.__fleetStartupChoiceSettle === settle) window.__fleetStartupChoiceSettle = undefined;
    list.removeEventListener("keydown", onKey);
    list.replaceChildren();
    panel.hidden = true;
    root.classList.remove("is-choosing");
    resolve(value);
  };
  window.__fleetStartupChoiceSettle = settle;
  const buttons = () => Array.from(list.querySelectorAll("button"));
  const onKey = (event) => {
    if (data.cancel && event.key === "Escape") {
      event.preventDefault();
      settle(null);
      return;
    }
    const all = buttons();
    const at = all.indexOf(document.activeElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1
      : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : null;
    if (next === null || all.length === 0) return;
    event.preventDefault();
    all[(next + all.length) % all.length].focus();
  };
  const option = (value, name, tag, hint) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "startup-choice-option";
    button.dataset.choice = String(value);
    const head = document.createElement("span");
    head.className = "startup-choice-name";
    const label = document.createElement("span");
    label.className = "startup-choice-label";
    label.textContent = name;
    head.append(label);
    if (tag) {
      const chip = document.createElement("span");
      chip.className = "startup-choice-tag";
      chip.textContent = tag;
      head.append(chip);
    }
    const sub = document.createElement("span");
    sub.className = "startup-choice-hint";
    sub.textContent = hint;
    button.append(head);
    if (hint) button.append(sub);
    button.addEventListener("click", () => {
      for (const other of buttons()) other.disabled = true;
      settle(value);
    }, { once: true });
    return button;
  };
  root.setAttribute("lang", data.lang);
  title.textContent = data.title;
  reason.textContent = data.reason;
  reason.hidden = !data.reason;
  note.textContent = data.note;
  list.setAttribute("aria-label", data.listLabel);
  list.replaceChildren(option(-1, data.local, "", data.localHint), ...data.distros.map((distro) => option(distro.index, distro.name, data.wsl, data.wslHint)));
  if (data.cancel) list.append(option(null, data.cancel, "", ""));
  list.addEventListener("keydown", onKey);
  root.classList.add("is-choosing");
  panel.hidden = false;
  const first = list.querySelector("button");
  if (first) first.focus();
})`;

/**
 * Windows 시작 선택 화면을 진입 화면 안에 띄우고 사람의 선택 하나를 기다린다.
 * `waitForEntryAction`처럼 프리로드·IPC·CSP 완화 없이 main 주도 `executeJavaScript`만 쓴다.
 * 반환: 이 컴퓨터 `-1`, 등록 배포판은 `options.distros`의 0부터 인덱스, 창이 닫히거나 렌더러가
 * 내려가거나 다시 불려 앞선 대기가 끊기면 `null`. 고른 뒤에는 직전 스냅샷 화면으로 돌아간다.
 */
export async function chooseStartupConsole(
  contents: EntryPageWebContents | WebContents,
  options: StartupConsoleChoiceOptions,
): Promise<number | null> {
  const copy = STARTUP_CHOICE_COPY[options.lang === "ko" ? "ko" : "en"];
  const distros = options.distros
    .map((name, index) => ({ name: typeof name === "string" ? name.trim() : "", index }))
    .filter((distro) => distro.name.length > 0);
  const data = {
    lang: options.lang === "ko" ? "ko" : "en",
    title: options.switching ? copy.switchTitle : copy.title,
    cancel: options.switching ? copy.cancel : null,
    reason: options.reason === "missing" ? copy.missing : options.reason === "failed" ? copy.failed : "",
    note: copy.note,
    listLabel: copy.listLabel,
    local: copy.local,
    localHint: copy.localHint,
    wsl: copy.wsl,
    wslHint: copy.wslHint,
    distros,
  };
  const script = STARTUP_CHOICE_RENDERER.replace("__STARTUP_CHOICE__", serializeSnapshot(data));
  const gone = watchContentsGone(contents);
  try {
    const value = await Promise.race([contents.executeJavaScript(script), gone.promise]);
    return value === STARTUP_CHOICE_THIS_COMPUTER || distros.some((distro) => distro.index === value) ? value as number : null;
  } catch {
    return null;
  } finally {
    gone.dispose();
  }
}

type GoneEvent = "destroyed" | "render-process-gone";

interface ContentsEvents {
  once(event: GoneEvent, listener: () => void): unknown;
  removeListener(event: GoneEvent, listener: () => void): unknown;
}

// 렌더러가 사라지면 executeJavaScript의 약속이 끝나지 않을 수 있다 — 그때는 null로 끝낸다.
function watchContentsGone(contents: EntryPageWebContents | WebContents): { promise: Promise<null>; dispose: () => void } {
  const events = contents as Partial<ContentsEvents>;
  if (typeof events.once !== "function" || typeof events.removeListener !== "function") return { promise: new Promise<null>(() => {}), dispose: () => {} };
  let done: () => void = () => {};
  const promise = new Promise<null>((resolve) => { done = () => resolve(null); });
  events.once("destroyed", done);
  events.once("render-process-gone", done);
  return {
    promise,
    dispose: () => {
      events.removeListener?.("destroyed", done);
      events.removeListener?.("render-process-gone", done);
    },
  };
}

export function createEntrySnapshotScript(snapshot: EntryPageSnapshot): string {
  return ENTRY_RENDERER.replace("__ENTRY_SNAPSHOT__", serializeSnapshot(normalizeEntrySnapshot(snapshot)));
}

export function normalizeEntrySnapshot(snapshot: EntryPageSnapshot): EntryPageSnapshot {
  const { palette, zoom, brandTarget, ...rest } = snapshot;
  const accepted = palette === undefined ? null : readEntryPalette(palette);
  const scaled = zoom !== undefined && isZoomFactor(zoom.page) && isZoomFactor(zoom.console) ? { zoom: { page: zoom.page, console: zoom.console } } : {};
  const target = readDesktopBrandTarget(brandTarget);
  const normalized: EntryPageSnapshot = { ...rest, ...(accepted ? { palette: accepted } : {}), ...scaled, ...(target ? { brandTarget: target } : {}) };
  return typeof normalized.progress === "number" ? { ...normalized, progress: clampProgress(normalized.progress) } : normalized;
}

// 렌더러의 CSS 변수로 들어가는 값이다 — 0.1–10 사이의 유한한 배율만 받는다. 그 밖이면 배율 1 좌표로 물러난다.
function isZoomFactor(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0.1 && value <= 10;
}

export function clampProgress(progress: number): number {
  return Math.max(0, Math.min(100, progress));
}

function serializeSnapshot(snapshot: unknown): string {
  return JSON.stringify(snapshot).replace(/[<>&\u2028\u2029]/g, (character) => ({ "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" })[character] ?? character);
}

/** 진입 문서에는 브리지를 붙이지 않는다. 이 문서가 살아 있는 동안 한 번의 닫기만 받는다. */
export async function waitForEntryClose(contents: WebContents, lang: string): Promise<boolean> {
  try {
    return await contents.executeJavaScript(`new Promise(resolve => {
      let close = document.getElementById("entry-close");
      if (!close) {
        close = document.createElement("button");
        close.id = "entry-close";
        close.type = "button";
        close.append(document.getElementById("entry-close-icon").content.cloneNode(true));
        document.body.prepend(close);
      }
      close.setAttribute("aria-label", ${lang === "ko" ? '"닫기"' : '"Close"'});
      close.addEventListener("click", () => resolve(true), { once: true });
    })`) === true;
  } catch {
    return false;
  }
}
