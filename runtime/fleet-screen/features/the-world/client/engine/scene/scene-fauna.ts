/** 초원·숲·고산·협곡의 인스턴싱 야생 동물(양·토끼·사슴·산양·도마뱀). */

import type { Group } from "three";

import type { SceneContext } from "./scene-context.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import type { SceneFrame } from "./scene-update.js";

export interface FaunaState {
  group: Group | null;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initFaunaState(ctx: SceneContext): void {
  ctx.fauna.group = null;
}

/** 동물 공유 지오메트리·재질·루트 그룹을 준비한다. */
export function setupFauna(_ctx: SceneContext): void {}

/** 정적 지형·길·충돌체 구축 후 서식지별 동물 무리를 배치한다. */
export function rebuildFauna(_ctx: SceneContext, _pass: WorldRebuildPass): void {}

/** 카메라 거리와 움직임 줄이기 설정을 반영해 동물 동작을 갱신한다. */
export function updateFauna(_ctx: SceneContext, _frame: SceneFrame): void {}

/** 동물 자원을 해제한다. */
export function disposeFauna(_ctx: SceneContext): void {}
