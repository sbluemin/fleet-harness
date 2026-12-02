/**
 * 하드웨어·제스처 뒤로 내비게이션 스택.
 *
 * 계약 6.2 `slots.shell.back.register(handler)`를 통해 런타임에 등록한다(옛 `window.__fleetMobileBack` 전역 제거).
 * 1) 열린 겹침(메뉴·시트)을 맨 위부터 하나 닫고,
 * 2) 쌓인 상세(설정 섹션 등)를 걷고,
 * 3) 남은 fallback(홈 복귀 등)을 실행하며, 더 갈 곳이 없으면 false를 돌려 런타임 기본 뒤로에 맡긴다.
 */
import { getTransitionalSlots } from "../../runtime/transitional/index.js";
import { markOpenedWithoutKeyboard } from "./mobile-input-modality.js";

interface BackLayer { readonly id: number; readonly close: () => void }

const layers: BackLayer[] = [];
let nextId = 1;

/** 겹침·상세가 열렸다고 알린다. 반환값은 그것이 닫혔을 때 부르는 해제 함수. 나중에 올린 것이 먼저 닫힌다. */
export function pushBackLayer(close: () => void): () => void {
  const id = nextId++;
  layers.push({ id, close });
  return () => {
    const index = layers.findIndex((layer) => layer.id === id);
    if (index >= 0) layers.splice(index, 1);
  };
}

/** 1·2순위 — 올라와 있는 겹침/상세가 있으면 맨 위 하나를 닫고 true. */
export function closeTopBackLayer(): boolean {
  const top = layers.at(-1);
  if (!top) return false;
  top.close();
  return true;
}

/** 모바일 배치가 서 있는 동안 `slots.shell.back`에 뒤로 핸들러를 등록한다. */
export function installMobileBackBridge(fallback: () => boolean): () => void {
  const back = getTransitionalSlots()?.shell.back ?? null;
  if (!back) return () => undefined;
  return back.register(() => {
    markOpenedWithoutKeyboard();
    if (closeTopBackLayer()) return true;
    return fallback();
  });
}
