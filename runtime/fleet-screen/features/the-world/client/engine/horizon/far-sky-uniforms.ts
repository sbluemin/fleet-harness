import type { Color, Vector3 } from "three";

/** 하늘 돔·먼 산맥·뭉게구름이 함께 읽는 값. 하늘 쪽이 매 프레임 채우고 나머지는 참조만 한다. */
export interface FarSkyUniforms {
  readonly uSkyTop: { readonly value: Color };
  readonly uSkyHorizon: { readonly value: Color };
  readonly uSunDir: { readonly value: Vector3 };
  readonly uSunColor: { readonly value: Color };
  readonly uSkyLight: { readonly value: Color };
  readonly uGroundLight: { readonly value: Color };
  readonly uFogDensity: { value: number };
  readonly uOvercast: { value: number };
  readonly uSnow: { value: number };
  readonly uNight: { value: number };
  readonly uTime: { value: number };
}
