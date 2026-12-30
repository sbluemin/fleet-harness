import {
  isRoutableLink,
  type OpenLinkGesture,
} from "@fleet-console/link/core";

import { getFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getBrowserEngineSnapshot } from "./browser-engine.js";
import { openBrowserLink } from "./browser-surface.js";

/**
 * Session 이 없는 표면(목표·Wiki·파일·도움말·Settings 등)의 링크 열기.
 *
 * 고를 브라우저가 내 브라우저 하나뿐이므로 카드를 세우지 않는다. 네이티브 페이지(`slots.pages !== null`)가
 * 있으면 외부 링크를 `slots.shell.openExternal`로 열고(원격 조작 모드는 플릿 브라우저로), 브라우저를 쓸 수
 * 없으면 false 를 돌려 호출부가 기존 앵커 동작으로 떨어지게 한다.
 */

export interface OtherLinkAvailability {
  readonly canOffer: boolean;
  readonly viewOnly: boolean;
}

export function readOtherLinkAvailability(): OtherLinkAvailability {
  const engine = getBrowserEngineSnapshot(getFleetLead());
  const remote = engine?.surfaceMode === "remote";
  return {
    canOffer: remote ? engine.available : engine === null || engine.available,
    viewOnly: engine?.surfaceMode === "viewer",
  };
}

export function openOtherSurfaceLink(url: string, _gesture: OpenLinkGesture): boolean {
  const slots = getScreenSlots();
  if (!slots?.pages) return false;
  if (!isRoutableLink(url, typeof window !== "undefined" ? window.location.origin : undefined)) return false;
  const availability = readOtherLinkAvailability();
  if (availability.viewOnly || !availability.canOffer) return false;
  // 원격 Desktop 은 플릿 브라우저로 연다. 웹은 위에서 떨어지고, viewer 는 viewOnly 로 막힌다.
  if (getBrowserEngineSnapshot(getFleetLead())?.surfaceMode === "remote") {
    void openBrowserLink(url, undefined, getFleetLead());
    return true;
  }
  slots.shell.openExternal(url);
  return true;
}
