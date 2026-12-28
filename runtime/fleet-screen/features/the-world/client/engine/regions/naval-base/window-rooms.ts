import { type IUniform, MeshStandardMaterial } from "three";

/**
 * 유리 한 장 뒤로 방이 있는 것처럼 그린다. 창마다 시선을 방 상자에 쏘므로 형상·드로우콜이 늘지 않는다.
 * GLB의 uv는 창 안의 0..1 좌표, uv1은 (창 폭 + 32 × 창 번호, 창 높이) 미터다.
 */
export function createWindowRooms(lit: boolean, night: IUniform<number>): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: 0x05080c, roughness: 0.16, metalness: 0 });
  material.name = lit ? "lit-rooms" : "quiet-rooms";
  const lamps = { value: lit ? 1 : 0 };
  material.customProgramCacheKey = () => "naval-window-rooms";
  material.onBeforeCompile = shader => {
    shader.uniforms.roomNight = night;
    shader.uniforms.roomLamps = lamps;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        #ifndef USE_UV1
          attribute vec2 uv1;
        #endif
        varying vec2 vPaneUv;
        varying vec3 vPane;
        varying vec3 vRoomRay;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vPaneUv = uv;
        vPane = vec3(mod(uv1.x, 32.0), uv1.y, floor(uv1.x / 32.0));
        vec3 roomEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vec3 roomRay = position - roomEye;
        vec3 roomSide = normalize(vec3(normal.z, 0.0001, -normal.x));
        vRoomRay = vec3(dot(roomRay, roomSide), roomRay.y, -dot(roomRay, normal));`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform float roomNight;
        uniform float roomLamps;
        varying vec2 vPaneUv;
        varying vec3 vPane;
        varying vec3 vRoomRay;
        float roomHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`)
      .replace("#include <emissivemap_fragment>", `
        vec2 paneSize = vPane.xy;
        float id = floor(vPane.z + 0.5);
        float chance = roomHash(vec2(id, 3.7));
        vec3 ray = normalize(vRoomRay);
        ray.z = max(ray.z, 0.04);
        vec2 at = vec2((vPaneUv.x - 0.5) * paneSize.x, vPaneUv.y * paneSize.y);

        // 창보다 조금 넓고 높은 방. 가장 먼저 닿는 벽이 보인다.
        float depth = clamp(paneSize.y * 0.62, 1.8, 4.6);
        vec3 low = vec3(-paneSize.x * 0.5 - 0.7, -0.75, 0.0);
        vec3 high = vec3(paneSize.x * 0.5 + 0.7, paneSize.y + 0.35, depth);
        vec3 start = vec3(at, 0.0);
        vec3 reach = (mix(low, high, step(0.0, ray)) - start) / (abs(ray) + 1e-4) * sign(ray + 1e-6);
        float travel = min(reach.x, min(reach.y, reach.z));
        vec3 hit = start + ray * travel;
        vec3 wall = mix(vec3(0.55, 0.40, 0.24), vec3(0.22, 0.34, 0.38), step(0.62, chance));
        vec3 room;
        if (travel == reach.z) {
          room = wall;
          float shelfTop = min(paneSize.y * 0.62, 3.6);
          vec2 cell = vec2(hit.x / 0.17, (hit.y + 0.75) / 0.62);
          vec2 inShelf = fract(cell);
          float tone = roomHash(floor(cell) + id);
          vec3 book = mix(vec3(0.42, 0.12, 0.08), vec3(0.10, 0.22, 0.36), step(0.45, tone));
          book = mix(book, vec3(0.74, 0.60, 0.34), step(0.8, tone)) * (0.55 + 0.45 * inShelf.x);
          book = mix(vec3(0.16, 0.08, 0.04), book, step(0.14, inShelf.y) * step(inShelf.y, 0.62 + tone * 0.34));
          float shelves = step(chance, 0.5) * step(hit.y, shelfTop);
          room = mix(room, book, shelves);
          // 책장이 없는 방에는 금테 액자를 건다.
          vec2 frame = abs(hit.xy - vec2(0.0, paneSize.y * 0.46)) - vec2(paneSize.x * 0.27, paneSize.y * 0.15);
          float edge = max(frame.x, frame.y);
          vec3 sea = mix(vec3(0.10, 0.30, 0.42), vec3(0.86, 0.68, 0.44), smoothstep(-0.3, 0.35, hit.y - paneSize.y * 0.46));
          vec3 art = mix(sea, vec3(0.74, 0.50, 0.17), step(-0.08, edge));
          room = mix(room, art, step(0.5, chance) * step(edge, 0.0));
        } else if (travel == reach.y) {
          // 아래에서 올려다보면 천장이 대부분이라 우물천장의 보가 깊이를 알려 준다.
          vec2 coffer = abs(fract(vec2(hit.x, hit.z) / 0.95) - 0.5);
          room = ray.y > 0.0
            ? mix(vec3(0.50, 0.37, 0.22), vec3(0.20, 0.11, 0.055), step(0.36, max(coffer.x, coffer.y)))
            : vec3(0.30, 0.16, 0.08);
        } else {
          room = wall * 0.82;
        }
        vec3 bulb = vec3(0.0, paneSize.y * 0.74, depth * 0.55);
        float near = distance(hit, bulb);
        float pool = 1.0 / (1.0 + near * near * (2.4 / depth));
        // 등은 방 가운데 떠 있어 걸으면 창틀 사이로 움직인다.
        vec2 hanging = (start + ray * (bulb.z / ray.z)).xy - bulb.xy;
        float radius = clamp(paneSize.x * 0.15, 0.12, 0.42);
        float shade = smoothstep(radius, radius * 0.55, length(hanging * vec2(1.0, 1.7)));
        float halo = exp(-dot(hanging, hanging) / (radius * radius * 7.0));

        // 유리 바로 뒤 커튼. 아래로 갈수록 묶여 좁아진다.
        vec2 cloth = (start + ray * (0.22 / ray.z)).xy;
        float drop = clamp(cloth.y / paneSize.y, 0.0, 1.0);
        float open = paneSize.x * (0.33 + 0.12 * smoothstep(0.75, 0.3, drop));
        float curtain = smoothstep(open - 0.03, open + 0.03, abs(cloth.x)) * step(1.2, paneSize.y);
        vec3 drape = mix(vec3(0.62, 0.50, 0.34), vec3(0.42, 0.10, 0.10), step(0.7, roomHash(vec2(id, 9.1))));
        drape *= 0.66 + 0.34 * sin(cloth.x * 34.0);

        vec3 glow = vec3(1.0, 0.66, 0.32);
        float lampNight = roomLamps * roomNight;
        vec3 dayLight = vec3(0.24, 0.27, 0.30) + glow * pool * (0.22 + 1.0 * roomLamps);
        // 불 꺼진 방도 셋 중 하나는 복도 불빛이 새어 든다.
        float spill = (1.0 - roomLamps) * step(0.66, roomHash(vec2(id, 5.3))) * 0.16;
        vec3 nightLight = glow * ((0.7 + 2.9 * pool) * roomLamps + spill) + vec3(0.016, 0.026, 0.046);
        vec3 light = mix(dayLight, nightLight, roomNight);
        vec3 seen = room * light;
        seen += glow * (shade * (0.55 + 1.9 * lampNight) + halo * (0.08 + 0.34 * lampNight)) * roomLamps;
        seen = mix(seen, drape * (mix(vec3(0.62, 0.66, 0.70), glow * 1.25 * roomLamps + 0.014, roomNight)), curtain);
        // 창틀 안쪽 그림자로 유리가 벽보다 들어가 보인다.
        vec2 rim = min(vec2(vPaneUv.x, 1.0 - vPaneUv.x) * paneSize.x, vec2(1.0 - vPaneUv.y, vPaneUv.y + 0.2) * paneSize.y);
        seen *= 0.42 + 0.58 * smoothstep(0.0, 0.3, min(rim.x, rim.y));
        float grazing = pow(1.0 - clamp(ray.z, 0.0, 1.0), 3.0);
        // 유리에 비친 하늘. 위로 갈수록 밝고 창마다 기울기가 조금 다르다.
        float tilt = vPaneUv.y + (vPaneUv.x - 0.5) * (chance - 0.5) * 0.9;
        vec3 sky = mix(vec3(0.10, 0.20, 0.27), vec3(0.36, 0.60, 0.78), smoothstep(0.05, 1.05, tilt));
        sky *= mix(1.0, 0.08, roomNight);
        totalEmissiveRadiance += mix(seen, sky, mix(0.40, 0.12, roomNight * roomLamps) + 0.42 * grazing);
        #include <emissivemap_fragment>`);
  };
  return material;
}
