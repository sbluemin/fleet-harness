import { DoubleSide, Mesh, type Object3D, ShaderMaterial, Vector4 } from "three";
import type { PropFinish } from "../../shared/prop-outfit.js";
import type { WorldProp, WorldPropLevel } from "./contract.js";
import { getWorldProp } from "./index.js";

// Hue turns in sixths. Keep the brass, eyes and cream details in their original paint.
const accent = { radio: 1, beacon: 2, squirrel: 3, keepGold: 4, ink: 5, duck: 6, gull: 7, comet: 8 };
const palettes: Record<string, [number, number, number]> = {
  "harbor-pirate": [3.15, 5.65, accent.ink],
  "spa-farm-duck": [3.3, 4.9, accent.duck],
  "harbor-gull": [-1.5, 1.4, accent.gull],
  "sky-wizard-hat": [-1.45, 1.2, accent.keepGold],
  "sky-comet": [1.3, -1.8, accent.comet],
  "spa-farm-glasses": [3.2, 5.1, accent.ink],
  "spring-bee": [1.45, -1.55, accent.keepGold],
  "winter-penguin": [-1.1, 1.25, accent.keepGold],
  "harbor-crab": [.52, -.68, 0],
  "uniforms-beret": [3.5, -1.15, 0],
  "forest-snow-scarlet-cap": [3.75, -1.18, 0],
  "uniforms-radio": [1.8, -1.65, accent.radio],
  "harbor-lantern": [3.45, 5.4, accent.beacon],
  "forest-snow-squirrel": [3.6, 4.8, accent.squirrel],
  "sky-galaxy": [-1.35, 1.25, accent.keepGold],
};

// Seasonal sets use the same treatments even before a model-specific accent is chosen.
const turns = {
  head: [1.65, -1.35], hand: [2.6, -1.8], buddy: [1.45, -1.25], halo: [2.35, -1.45],
  face: [2.1, -1.6], neck: [1.55, -1.65], back: [1.85, -1.4], trail: [1.2, -1.6],
} as const;
const effects = { head: 1, hand: 2, buddy: 3, halo: 4, face: 5, neck: 6, back: 7, trail: 8 };

export const propLight = `
uniform vec4 finish;
vec3 propPaint(vec3 rgb) {
  if (finish.x == 0.) return rgb;
  float hi = max(rgb.r, max(rgb.g, rgb.b));
  float lo = min(rgb.r, min(rgb.g, rgb.b));
  float d = hi - lo;
  if (finish.y == ${accent.ink}. && hi < .09) {
    return finish.x < 4. ? vec3(.014,.21,.39) : vec3(.47,.028,.16);
  }
  if (finish.y == ${accent.squirrel}. && rgb.r > .95 && rgb.g > .65 && rgb.b < .35) {
    return finish.x < 4. ? vec3(.03, .87, .82) : vec3(.77, .26, 1.);
  }
  if (hi < .075 || d < hi * .38) return rgb;
  float h = hi == rgb.r ? (rgb.g-rgb.b)/d : hi == rgb.g ? 2.+(rgb.b-rgb.r)/d : 4.+(rgb.r-rgb.g)/d;
  h = mod(h, 6.);
  if (finish.y == ${accent.radio}. && (h < 2. || h > 4.5)) return rgb;
  if (finish.y == ${accent.radio}.) { lo += .025; d = max(d, .23); }
  if (finish.y == ${accent.beacon}. && h > .35 && h < 5.) return rgb;
  if (finish.y == ${accent.squirrel}.) {
    if (h > .36 && h < .58 && lo < .05) h = 5.8;
    if (h < 5.4 || hi < .8) return rgb;
  }
  if (finish.y == ${accent.keepGold}. && h < 1.3) return rgb;
  if (finish.y == ${accent.duck}. && h > .12 && h < 1.3) return rgb;
  if (finish.y == ${accent.gull}. && h > .2 && h < 2.) return rgb;
  if (finish.y == ${accent.comet}. && h < 1.3) {
    return finish.x > 0. ? vec3(1.,.48,.14) : vec3(1.,.72,.92);
  }
  vec3 wheel = abs(mod(h + finish.x + vec3(0., 4., 2.), 6.) - 3.) - 1.;
  return lo + d * clamp(wheel, 0., 1.);
}
vec3 propLit(vec3 paint, vec3 n) {
  float light = .56 + .66 * max(0., dot(n, normalize(vec3(.4,.85,.6))));
  return pow(propPaint(paint) * light, vec3(.4545));
}`;

export const propShine = `
uniform vec4 finish;
vec3 propGlow(vec3 lit, vec3 p) {
  if (finish.z == 0.) return lit;
  float pulse = .5 + .5 * sin(finish.w);
  float beam = 0.;
  vec3 glow = vec3(.65, .94, 1.);
  if (finish.z == 1.) {
    beam = 1. - smoothstep(.01, .16, abs(p.x + .35*p.y - .78*sin(finish.w)));
  } else if (finish.z == 2.) {
    beam = smoothstep(-.03, .04, p.y) * (1. - smoothstep(.11, .17, p.y));
    beam *= .45 + .55 * pulse;
    glow = vec3(1., .8, .32);
  } else if (finish.z == 3.) {
    beam = smoothstep(.03, .19, p.x + p.y) * (.3 + .7*pulse);
    glow = vec3(1., .68, .21);
  } else if (finish.z == 4.) {
    beam = smoothstep(.14, .39, dot(p.xz, vec2(sin(finish.w), cos(finish.w))));
    glow = vec3(1., .84, .53);
  } else if (finish.z == 5.) {
    beam = 1. - smoothstep(.015, .105, abs(abs(p.x) - .32*pulse));
  } else if (finish.z == 6.) {
    beam = 1. - smoothstep(.01, .17, abs(p.x + .15*sin(finish.w)));
    glow = vec3(1., .69, .46);
  } else if (finish.z == 7.) {
    beam = .5 + .5*cos(abs(p.x)*8. - finish.w);
  } else {
    beam = .5 + .5*cos(length(p.xz)*16. - finish.w*2.);
  }
  float bright = smoothstep(.15, .65, max(lit.r,max(lit.g,lit.b)));
  return lit + (1. - lit) * glow * bright * (.03 + .06*pulse + beam*.58);
}`;

export function propMaterial(prop: WorldProp, style: PropFinish) {
  const palette = palettes[prop.id] ?? [...turns[prop.slot], 0] as const;
  const turn = style.color === 1 ? palette[0] : style.color === 2 ? palette[1] : 0;
  const effect = effects[prop.slot];
  return new ShaderMaterial({
    vertexColors: true, side: DoubleSide, toneMapped: false,
    uniforms: { finish: { value: new Vector4(turn, palette[2], style.level === 3 ? effect : 0, 0) } },
    vertexShader: `
      varying vec3 lit;
      varying vec3 localPos;
      ${propLight}
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        localPos = position;
        lit = propLit(color.rgb, normalize(mat3(modelMatrix) * normal));
      }`,
    fragmentShader: `
      varying vec3 lit;
      varying vec3 localPos;
      ${propShine}
      void main() { gl_FragColor = vec4(propGlow(lit, localPos), 1.); }`,
  });
}

const tau = Math.PI * 2;
export function propPhase(time: number, loop: number, period: number) {
  return loop ? time * tau * Math.max(1, Math.round(loop / period)) / loop : time * tau / period;
}

// The caller owns the clone and its original shared resources, including in the gallery.
export function applyPropFinish(model: Object3D, id: string, level: WorldPropLevel, color: number) {
  const prop = getWorldProp(id);
  if (!prop || level === 1) return { update(_time: number, _reduced: boolean, _loop?: number) {}, dispose() {} };
  const material = propMaterial(prop, { level, color });
  const paint: Vector4 = material.uniforms.finish!.value;
  const originals = new Map<Mesh, Mesh["material"]>();
  model.traverse(child => {
    if (child instanceof Mesh) {
      originals.set(child, child.material);
      child.material = material;
    }
  });
  const { x, y, z } = model.rotation;
  const base = model.position.y;
  const scale = model.scale.clone();
  const { slot } = prop;
  return {
    update(time: number, reduced: boolean, loop = 0) {
      if (level !== 3) return;
      const phase = reduced ? 0 : propPhase(time, loop, 3.8);
      paint.w = phase;
      const wave = Math.sin(phase);
      switch (slot) {
        case "head": model.rotation.z = z + .052 * wave; break;
        case "halo": model.rotation.y = y + .48 * wave; break;
        case "hand": model.rotation.z = z + .16 * wave; break;
        case "buddy":
          model.rotation.z = z + .16 * wave;
          model.position.y = base + .075 * wave;
          break;
        case "face": model.rotation.z = z + .04 * wave; break;
        case "neck": model.rotation.z = z + .085 * wave; break;
        case "back": model.rotation.x = x + .12 * wave; break;
        case "trail": model.scale.copy(scale).multiplyScalar(1 + .12 * wave); break;
      }
    },
    dispose() {
      model.rotation.set(x, y, z);
      model.position.y = base;
      model.scale.copy(scale);
      for (const [mesh, original] of originals) mesh.material = original;
      material.dispose();
    },
  };
}
