/** 넓은 빙판에서만 큰 금 사이를 눈더미로 덮고, 드러난 곳에 가는 금을 남긴다. */
export const LAKE_ICE_GLSL = /* glsl */ `
vec3 lakeIce(vec2 p, float shore, vec3 viewDir, float extent) {
  float drift = brookIceMacro(p);
  float fine = brookIceFine(p);
  float snow = smoothstep(0.32, 0.68, drift + 0.18 * (fine - 0.5));
  // 휘어진 큰 균열은 바람에 눈이 쓸려 나간 자리에서만 선명하다.
  vec2 sheet = mix(p, p * vec2(0.64, 0.55) + vec2(drift, fine) * vec2(0.46, 0.14), extent);
  float branches = 0.0;
  if (extent > 0.0 && drift < 0.46) {
    float vein = cellEdge(p * 1.16 + vec2(5.7, 3.3));
    branches = (1.0 - smoothstep(0.004, 0.034, vein)) * (1.0 - smoothstep(0.18, 0.46, drift));
  }
  BrookIce ice = brookIce(sheet, shore, drift, fine, branches * extent, vec3(0., 1., 0.), viewDir);
  vec3 powder = mix(vec3(.62, .82, .95), vec3(.94, .97, 1.), clamp(shore + .24 * fine, 0., 1.));
  powder = mix(powder, vec3(.86, .72, .78), .75 * brookDusk());
  powder = mix(powder, vec3(.16, .27, .43), brookNight());
  return mix(ice.color, powder, extent * snow * (.89 + .1 * fine));
}
`;
