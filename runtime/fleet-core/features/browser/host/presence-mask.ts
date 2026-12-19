import {
  DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS,
  isDesktopBrowserPresenceMask,
  type DesktopBrowserPresenceMask,
  type DesktopBrowserPresenceRegion,
} from "@fleet-console/protocol/desktop/browser-chrome";
import type { CdpClient } from "./cdp.js";
import { isSensitiveNetworkPath } from "./network-diagnostics.js";

const PRESENCE_MASK_WORLD_NAME = "fleet-presence-mask";

/**
 * 민감 경로 또는 검사 불가능한 스킴(chrome://, devtools://, file:// 등)이면 전체 뷰포트를 즉시 차단한다.
 * 빈 주소·`about:blank` 는 초기 불명(unknown) 상태로 남겨 fail-closed 를 유지한다.
 */
export function isBlockedPresenceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === "about:blank") return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return true;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return true;
  }
  return isSensitiveNetworkPath(trimmed);
}

export function samePresenceMask(
  a: DesktopBrowserPresenceMask | undefined,
  b: DesktopBrowserPresenceMask | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.pageEpoch !== b.pageEpoch || a.state !== b.state) return false;
  if (a.regions.length !== b.regions.length) return false;
  for (let i = 0; i < a.regions.length; i += 1) {
    const ra = a.regions[i]!;
    const rb = b.regions[i]!;
    if (ra.x !== rb.x || ra.y !== rb.y || ra.width !== rb.width || ra.height !== rb.height) {
      return false;
    }
  }
  return true;
}

/**
 * 격리된 읽기 전용 문맥에서 현재 뷰포트(`window.innerWidth × window.innerHeight`) 기준
 * 민감·입력 영역 및 교차 출처 iframe 의 정규화 `[0, 1]` 사각형만 수집한다.
 * 선택자·텍스트·라벨·URL·입력값은 절대 수집·반환하지 않는다.
 */
export const PRESENCE_MASK_PROBE_EXPRESSION = `(() => {
  const MAX_REGIONS = ${DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS};
  const MAX_ELEMENTS = 10000;
  const vw = Number(window.innerWidth);
  const vh = Number(window.innerHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    return { ok: false };
  }

  const sensitivePattern = /password|passwd|passcode|secret|token|api[ _-]?key|pin\\b|otp|one-time|verification|cc-|card|cvv|cvc|webauthn|비밀|암호|인증|보안|카드|주민|계좌|토큰/i;
  const skipTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "META", "LINK", "HEAD", "TITLE", "BR", "WBR"]);
  const sensitiveSkipTags = new Set(["HTML", "BODY", "HEAD", "MAIN"]);
  const maskedRoles = new Set(["textbox", "searchbox", "combobox", "menu", "alertdialog"]);
  const textSecurityRe = /^(circle|disc|square)$/i;

  const regions = [];
  let overflow = false;
  let inspected = 0;

  const roundDown = (v) => Math.max(0, Math.min(1, Math.floor(v * 10000) / 10000));
  const roundUp = (v) => Math.max(0, Math.min(1, Math.ceil(v * 10000) / 10000));

  const containsRect = (outer, inner) =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;

  const addClippedRect = (left, top, right, bottom, clipLeft, clipTop, clipRight, clipBottom) => {
    const l = Math.max(left, clipLeft);
    const t = Math.max(top, clipTop);
    const r = Math.min(right, clipRight);
    const b = Math.min(bottom, clipBottom);
    if (!Number.isFinite(l) || !Number.isFinite(t) || !Number.isFinite(r) || !Number.isFinite(b)) return;
    if (r <= l || b <= t) return;
    const x = roundDown(l / vw);
    const y = roundDown(t / vh);
    const x2 = roundUp(r / vw);
    const y2 = roundUp(b / vh);
    const width = Math.min(1 - x, Math.round((x2 - x) * 10000) / 10000);
    const height = Math.min(1 - y, Math.round((y2 - y) * 10000) / 10000);
    if (width <= 0 || height <= 0) return;
    const next = { x, y, width, height };
    for (let i = 0; i < regions.length; i += 1) {
      if (containsRect(regions[i], next)) return;
    }
    for (let i = regions.length - 1; i >= 0; i -= 1) {
      if (containsRect(next, regions[i])) regions.splice(i, 1);
    }
    if (regions.length >= MAX_REGIONS) {
      overflow = true;
      return;
    }
    regions.push(next);
  };

  const isVisible = (el, view) => {
    if (!el.isConnected) return false;
    if (el.closest("[hidden]")) return false;
    const style = view.getComputedStyle(el);
    if (!style) return false;
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    const opacity = Number.parseFloat(style.opacity || "1");
    if (Number.isFinite(opacity) && opacity <= 0) return false;
    return el.getClientRects().length > 0;
  };

  const isSensitiveElement = (el, view) => {
    const tag = el.tagName;
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "text").trim().toLowerCase();
      return type !== "hidden";
    }
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.hasAttribute("inert")) return true;
    if (el.getAttribute("data-presence-exclude") === "true") return true;
    if (el.hasAttribute("contenteditable")) {
      const ce = (el.getAttribute("contenteditable") || "").trim().toLowerCase();
      if (ce !== "false") return true;
    }
    const role = (el.getAttribute("role") || "").trim().toLowerCase();
    if (role && maskedRoles.has(role)) return true;

    if (!sensitiveSkipTags.has(tag)) {
      const clues = [
        el.id,
        el.getAttribute("name"),
        el.getAttribute("autocomplete"),
        el.getAttribute("placeholder"),
        el.getAttribute("aria-label"),
        el.getAttribute("data-testid"),
      ];
      for (let i = 0; i < clues.length; i += 1) {
        const clue = clues[i];
        if (clue && sensitivePattern.test(clue)) return true;
      }
    }

    const style = view.getComputedStyle(el);
    if (style && textSecurityRe.test(style.webkitTextSecurity || "")) return true;
    return false;
  };

  const walkRoot = (root, view, offsetX, offsetY, clipLeft, clipTop, clipRight, clipBottom) => {
    if (overflow || !root) return;
    const stack = [];
    if (root.nodeType === 9) {
      if (root.documentElement) stack.push(root.documentElement);
    } else if (root.children) {
      for (let i = root.children.length - 1; i >= 0; i -= 1) stack.push(root.children[i]);
    }

    while (stack.length > 0) {
      if (overflow) return;
      const el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      if (skipTags.has(el.tagName)) continue;
      inspected += 1;
      if (inspected > MAX_ELEMENTS) {
        overflow = true;
        return;
      }

      if (el.tagName === "IFRAME") {
        if (isVisible(el, view)) {
          const rect = el.getBoundingClientRect();
          const left = rect.left + offsetX;
          const top = rect.top + offsetY;
          const right = rect.right + offsetX;
          const bottom = rect.bottom + offsetY;
          let sameOriginDoc = null;
          let sameOriginWin = null;
          try {
            const doc = el.contentDocument;
            const win = el.contentWindow;
            if (
              doc &&
              win &&
              win.location &&
              win.location.origin === window.location.origin &&
              window.location.origin !== "null"
            ) {
              sameOriginDoc = doc;
              sameOriginWin = win;
            }
          } catch {
            sameOriginDoc = null;
          }
          if (!sameOriginDoc || el.hasAttribute("inert") || el.getAttribute("data-presence-exclude") === "true") {
            addClippedRect(left, top, right, bottom, clipLeft, clipTop, clipRight, clipBottom);
          } else {
            const nextClipLeft = Math.max(clipLeft, left);
            const nextClipTop = Math.max(clipTop, top);
            const nextClipRight = Math.min(clipRight, right);
            const nextClipBottom = Math.min(clipBottom, bottom);
            if (nextClipRight > nextClipLeft && nextClipBottom > nextClipTop) {
              walkRoot(sameOriginDoc, sameOriginWin, left, top, nextClipLeft, nextClipTop, nextClipRight, nextClipBottom);
            }
          }
        }
        continue;
      }

      if (isSensitiveElement(el, view) && isVisible(el, view)) {
        const rect = el.getBoundingClientRect();
        addClippedRect(
          rect.left + offsetX,
          rect.top + offsetY,
          rect.right + offsetX,
          rect.bottom + offsetY,
          clipLeft,
          clipTop,
          clipRight,
          clipBottom,
        );
        if (overflow) return;
      }

      if (el.shadowRoot) {
        walkRoot(el.shadowRoot, view, offsetX, offsetY, clipLeft, clipTop, clipRight, clipBottom);
        if (overflow) return;
      }
      const children = el.children;
      if (children && children.length > 0) {
        for (let i = children.length - 1; i >= 0; i -= 1) {
          stack.push(children[i]);
        }
      }
    }
  };

  walkRoot(document, window, 0, 0, 0, 0, vw, vh);
  if (overflow) return { ok: false };
  return { ok: true, regions };
})()`;

function unknownMask(pageEpoch: number): DesktopBrowserPresenceMask {
  return { pageEpoch, state: "unknown", regions: [] };
}

export function normalizePresenceMaskProbeResult(
  pageEpoch: number,
  raw: unknown,
): DesktopBrowserPresenceMask {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return unknownMask(pageEpoch);
  }
  const record = raw as { ok?: unknown; regions?: unknown };
  if (record.ok !== true || !Array.isArray(record.regions)) {
    return unknownMask(pageEpoch);
  }
  if (record.regions.length > DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS) {
    return unknownMask(pageEpoch);
  }
  const regions: DesktopBrowserPresenceRegion[] = [];
  for (const item of record.regions) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return unknownMask(pageEpoch);
    }
    const r = item as Record<string, unknown>;
    const x = r.x;
    const y = r.y;
    const width = r.width;
    const height = r.height;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number"
    ) {
      return unknownMask(pageEpoch);
    }
    regions.push({ x, y, width, height });
  }
  const candidate: DesktopBrowserPresenceMask = {
    pageEpoch,
    state: "ready",
    regions,
  };
  return isDesktopBrowserPresenceMask(candidate) ? candidate : unknownMask(pageEpoch);
}

/**
 * 격리된 읽기 전용 CDP `Runtime.evaluate` 로 현재 문서의 민감·입력 영역 마스크를 수집한다.
 * 프로브 오류, 뷰포트 비유효, 상한(64) 초과 시 fail-closed `{ pageEpoch, state: "unknown", regions: [] }` 를 돌려준다.
 */
export async function probeBrowserPresenceMask(
  client: CdpClient,
  sessionId: string,
  frameId: string | null,
  pageEpoch: number,
): Promise<DesktopBrowserPresenceMask> {
  try {
    let contextId: number | undefined;
    let targetFrameId = frameId;
    if (!targetFrameId) {
      const tree = await client.send<{ frameTree?: { frame?: { id?: string } } }>(
        "Page.getFrameTree",
        {},
        sessionId,
      );
      targetFrameId = typeof tree?.frameTree?.frame?.id === "string" ? tree.frameTree.frame.id : null;
    }
    if (targetFrameId) {
      const world = await client.send<{ executionContextId?: unknown }>(
        "Page.createIsolatedWorld",
        { frameId: targetFrameId, worldName: PRESENCE_MASK_WORLD_NAME },
        sessionId,
      );
      if (typeof world?.executionContextId === "number" && Number.isSafeInteger(world.executionContextId)) {
        contextId = world.executionContextId;
      }
    }
    const evaluated = await client.send<{
      result?: { value?: unknown };
      exceptionDetails?: unknown;
    }>(
      "Runtime.evaluate",
      {
        expression: PRESENCE_MASK_PROBE_EXPRESSION,
        ...(contextId !== undefined ? { contextId } : {}),
        returnByValue: true,
        silent: true,
        awaitPromise: false,
        userGesture: false,
      },
      sessionId,
    );
    if (evaluated.exceptionDetails) {
      return unknownMask(pageEpoch);
    }
    return normalizePresenceMaskProbeResult(pageEpoch, evaluated.result?.value);
  } catch {
    return unknownMask(pageEpoch);
  }
}
