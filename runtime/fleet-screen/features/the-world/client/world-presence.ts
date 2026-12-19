import {
  formatPresenceAnchor,
  formatPresenceTarget,
} from "@fleet-console/protocol/foundation/presence/contract";
import { getServerStorePresenceSurface } from "../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

/**
 * 더 월드 공용 협업 표시층 헬퍼.
 *
 * - 공용 입구(`getServerStorePresenceSurface(store, doc)`)를 그대로 사용한다.
 */

export type WorldPresencePanel = ReturnType<ReturnType<typeof getServerStorePresenceSurface>["registerTarget"]>;

export type WorldStaticSignpostId = "guild-hall" | "roundtable" | "campfire" | "notice-board";

export const WORLD_ROOM_MAIN_TARGET = formatPresenceTarget({ kind: "world-room", roomId: "main" }) ?? "world:main";
export const WORLD_MAILBOX_MAIN_TARGET = formatPresenceTarget({ kind: "world-mailbox", mailboxId: "main" }) ?? "mailbox:main";

const EXTERNAL_SURFACE_BOUNDARY_SELECTOR =
  ".group-chat, .world-objective-detail-body, .command-board-sheet";

const WORLD_ANCHOR_WRAPPER_SELECTOR =
  ".the-world-actor-anchor, .the-world-trophy-plaque-anchor";

const WORLD_SIGNPOST_BUTTON_SELECTOR =
  ".the-world-guild-sign, .the-world-roundtable-sign, .the-world-campfire-sign, .the-world-notice-sign, .the-world-village-sign, .the-world-sky-pin, .the-world-trophy-plaque, .the-world-standup-card, .the-world-standup-pill, .the-world-nametag:not(.is-player)";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function resolveEventTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  if ("nodeType" in target) {
    const node = target as Node;
    if (node.nodeType === 1) return node as Element;
    return node.parentElement ?? null;
  }
  return null;
}

/**
 * 플로우(목표 상세)·컴패니언(공용 `.group-chat`) 소관 영역 내부인지 판별한다.
 * 해당 영역 내부에서 발생한 이벤트는 월드 활동으로 가져가지 않는다.
 */
export function isExcludedWorldPresenceTarget(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest(EXTERNAL_SURFACE_BOUNDARY_SELECTOR));
}

/**
 * 실제 텍스트 입력이 일어나는 월드 소관 입력창인지 판별한다.
 * `.group-chat`·목표 상세·우체통 모달 내부 입력은 제외한다.
 */
export function isWorldOwnedEditableTarget(target: EventTarget | null, worldRoot: Element): boolean {
  const el = resolveEventTargetElement(target);
  if (!el || !worldRoot.contains(el)) return false;
  if (isExcludedWorldPresenceTarget(el)) return false;
  if (el.closest(".the-world-mailbox-modal")) return false;
  if (el.tagName === "TEXTAREA") {
    const ta = el as HTMLTextAreaElement;
    return !ta.disabled && !ta.readOnly;
  }
  if (el.tagName === "INPUT") {
    const input = el as HTMLInputElement;
    if (input.disabled || input.readOnly) return false;
    const type = (input.type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * `wrapper`에서 실제 보이는 푯말·라벨 버튼 요소를 찾는다.
 * 크기 0 래퍼·본인 플레이어(`.is-player`)·입력창·캔버스는 제외한다.
 */
export function resolveVisibleWorldSignpostElement(wrapper: Element | null): HTMLElement | null {
  if (!wrapper) return null;
  const candidate = wrapper.querySelector<HTMLElement>(WORLD_SIGNPOST_BUTTON_SELECTOR);
  if (!candidate || candidate.classList.contains("is-player")) return null;
  return candidate;
}

/**
 * 푯말·라벨 앵커가 현재 화면에 가려지거나 숨겨지지 않고 실제 표시 중인지 판정한다.
 * `dataset.anchorHidden === "true"`, `visibility: hidden`, opacity 0, 모달/정지 상태를 즉시 차단한다.
 */
export function isWorldSignpostDisplayable(
  _clientX: number,
  _clientY: number,
  element: Element,
): boolean {
  if (!element.isConnected) return false;
  if (element.classList.contains("is-player")) return false;

  const root = element.closest<HTMLElement>(".the-world-root");
  if (root) {
    if (
      root.classList.contains("is-suspended")
      || root.classList.contains("is-modal-open")
      || root.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
  }

  const wrapper = element.closest<HTMLElement>(WORLD_ANCHOR_WRAPPER_SELECTOR);
  if (wrapper) {
    if (
      wrapper.dataset.anchorHidden === "true"
      || wrapper.style.visibility === "hidden"
      || wrapper.style.display === "none"
    ) {
      return false;
    }
  }

  const win = element.ownerDocument?.defaultView;
  if (win && typeof win.getComputedStyle === "function") {
    const targets: Element[] = wrapper ? [element, wrapper] : [element];
    for (const node of targets) {
      const style = win.getComputedStyle(node);
      if (style.visibility === "hidden" || style.visibility === "collapse" || style.display === "none") {
        return false;
      }
      if (style.opacity !== "") {
        const parsedOpacity = Number.parseFloat(style.opacity);
        if (Number.isFinite(parsedOpacity) && parsedOpacity <= 0.03) {
          return false;
        }
      }
    }
  }

  const rect = element.getBoundingClientRect();
  return Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0;
}

export function formatWorldStaticSignpostAnchor(signpostId: WorldStaticSignpostId): string | null {
  return formatPresenceAnchor({ kind: "signpost", signpostId });
}

export function formatWorldVillageSignpostAnchor(commodoreId: string): string | null {
  const trimmed = commodoreId.trim();
  if (!trimmed) return null;
  return formatPresenceAnchor({ kind: "signpost", signpostId: `village.${trimmed}` });
}

export function formatWorldActorSignpostAnchor(actorId: string): string | null {
  if (actorId.startsWith("commodore:")) {
    const id = actorId.slice("commodore:".length).trim();
    return id ? formatPresenceAnchor({ kind: "signpost", signpostId: `commodore.${id}` }) : null;
  }
  if (actorId.startsWith("commander:")) {
    const id = actorId.slice("commander:".length).trim();
    return id ? formatPresenceAnchor({ kind: "signpost", signpostId: `commander.${id}` }) : null;
  }
  if (actorId.startsWith("member:")) {
    const id = actorId.slice("member:".length).trim();
    return id ? formatPresenceAnchor({ kind: "signpost", signpostId: `member.${id}` }) : null;
  }
  return null;
}

export function getWorldPresenceSurface(store: ServerStore, doc: Document) {
  return getServerStorePresenceSurface(store, doc);
}
