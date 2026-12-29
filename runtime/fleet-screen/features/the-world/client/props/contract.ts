import type { Object3D, ShaderMaterial } from "three";

import type { PropDye } from "../../../character/props/prop-palette.js";
import type { WorldPropSlot } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

export type { WorldWardrobe } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
export type PropTarget = "admiral" | `commodore:${string}` | `commanders:${string}`;
export type PropSlot = WorldPropSlot;
export type PropText = { ko: string; en: string };
export type PropRecord = {
  kind: "record";
  source?: "activity" | "fish" | "stamp" | "world";
  id: string;
  min?: number;
  max?: number;
};
export type PropUnlock =
  | PropRecord
  | { kind: "all"; conditions: readonly PropRecord[] }
  | { kind: "craft"; costs: readonly { id: string; count: number }[] }
  | { kind: "discover"; x: number; z: number; radius: number }
  | { kind: "complete" };
export type PropRarity = "common" | "rare" | "epic" | "legendary" | "mythic";

/**
 * 도전 소품(에픽·전설·신화)이 고르는 이펙트. 소품은 모양과 색만 고르고,
 * 입자 수·밝기·겹은 등급이 정한다. 그래서 아래 등급이 위 등급보다 화려해질 수 없다.
 * 좌표는 모델과 같은 공간(원점은 착용 자리, +y 위, +z 앞)이다.
 * 데스크톱 컴패니언은 소품 둘레 밖을 잘라 내므로 퍼지는 범위를 모델 가까이에 둔다.
 */
export interface PropEffect {
  /** 입자가 움직이는 길. */
  readonly motion: "orbit" | "rise" | "fall" | "drift" | "burst" | "stream";
  /** 입자 하나의 모양. */
  readonly spark: "star" | "mote" | "snow" | "petal" | "flame" | "drop" | "bubble" | "feather" | "leaf" | "note" | "bolt";
  /** 표시할 sRGB 색. 첫 색이 바탕, 둘째 색이 반짝임이다. */
  readonly colors: readonly [number, number];
  readonly center?: readonly [number, number, number];
  /** 이펙트가 퍼지는 반지름. 기본값은 모델 크기에서 구한다. */
  readonly radius?: number;
  /** 동행(buddy) 신화 전용. 모델이 몸 둘레를 `period`초에 한 바퀴 돈다(6초 이상). */
  readonly circle?: { readonly period: number };
  /** 신화 전용 고유 연출. 위 이펙트에 더해진다. `() => import("./my-effect.js")` */
  readonly signature?: () => Promise<{ readonly default: PropSignature }>;
}

/**
 * 신화 소품이 제 폴더에 두는 연출. 만든 재질은 kit가, 형상은 dispose가 정리한다.
 * Mesh로만 만들고(Points·Line 제외), 난수나 프레임 누적 없이 `phase`만으로 자리를 정한다.
 * 컴패니언은 초당 12~20장으로 그리며 블룸이 없으니, 번짐 없이도 읽히는 모양이어야 한다.
 */
export type PropSignature = (kit: PropSignatureKit) => {
  readonly node: Object3D;
  /** 움직임까지 포함해 연출이 닿는 가장 먼 거리(모델 원점 기준). 이 밖은 잘린다. */
  readonly reach: number;
  update?(frame: PropEffectFrame): void;
  dispose(): void;
};

export interface PropSignatureKit {
  readonly colors: readonly [number, number];
  /**
   * 더 월드와 컴패니언에서 같은 색으로 보이는 반투명 재질.
   * `fragment`는 `vec4 effect(vec2 uv, vec3 p, float clock)`을 정의하고 표시할 색과 불투명도를 돌려준다.
   * `clock`은 `period`초마다 0에서 2π까지 돌며, 동작 줄이기에서는 멈춘다.
   */
  material(options: { fragment: string; period: number; glow?: boolean }): ShaderMaterial;
}

export interface PropEffectFrame {
  readonly reduced: boolean;
  /** 초상화의 반복 재생에서도 이음매가 없는 위상(라디안). 동작 줄이기에서는 0이다. */
  phase(period: number): number;
}

export interface WorldProp {
  readonly id: string;
  readonly slot: PropSlot;
  readonly name: PropText;
  readonly description: PropText;
  readonly hint: PropText;
  readonly rarity: PropRarity;
  readonly unlock: PropUnlock;
  readonly model: string;
  readonly offset?: readonly [number, number, number];
  readonly scale?: number;
  /** 후광(halo) 전용. 모델에서 머리 위에 얹히는 높이. 몸을 감싸 아래로 내려오는 후광만 적는다. */
  readonly rest?: number;
  readonly effect?: PropEffect;
  /** 공방에서 고르는 두 가지 색. 첫 값은 바꿀 바탕색의 색상(0~6), 나머지는 `prop-palette.ts`의 염료 이름이다. */
  readonly palette?: readonly [hue: number, first: PropDye, second: PropDye];
}
export interface WorldPropSet {
  readonly id: string;
  readonly name: PropText;
  readonly props: readonly WorldProp[];
}

export type {
  WorldBoxDrop, WorldBoxReceipt, WorldCollection, WorldCollectionAction, WorldCollectionCost, WorldCollectionSnapshot, WorldPropLevel,
} from "@fleet-console/protocol/features/the-world/shared/world-collection";
