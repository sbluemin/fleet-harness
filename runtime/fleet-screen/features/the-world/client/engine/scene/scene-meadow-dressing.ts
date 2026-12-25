/** 지역 밖 초원의 낮은 언덕·꽃밭 색 변주·키 큰 풀·바위 및 길가 쉼터·이정표·작은 다리·야영지. */

import type { SceneContext } from "./scene-context.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";

/** 지역 밖 초원에 더하는 낮은 언덕 높이 오프셋(m). 길·시냇물·광장·마을·지역 근처에서는 0으로 감쇠한다. */
export function sampleMeadowHillOffset(_x: number, _z: number): number {
  return 0;
}

/** 구역별 색이 다른 꽃밭을 만들기 위한 들꽃 색(sRGB hex) 선택 훅. */
export function meadowFlowerColor(_x: number, _z: number, defaultHex: number): number {
  return defaultHex;
}

/** 초원(꽃밭·키 큰 풀·바위)과 길가(쉼터·이정표·작은 다리·야영지) 정적 배치를 올린다. */
export function placeMeadowDressing(_ctx: SceneContext, _pass: WorldRebuildPass): void {}
