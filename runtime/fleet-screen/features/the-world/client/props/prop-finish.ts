import { ACESFilmicToneMapping, Color, DoubleSide, LinearSRGBColorSpace, Mesh, type Object3D, ShaderMaterial, Vector4 } from "three";
import type { PropFinish } from "../../shared/prop-outfit.js";
import type { WorldProp, WorldPropLevel } from "./contract.js";
import { propPalette } from "./prop-palette.js";
import { getWorldProp } from "./index.js";

// Masks protect defining details that overlap the main pigment in hue.
const accent = { radio: 1, beacon: 2, squirrel: 3, keepGold: 4, ink: 5, duck: 6, gull: 7, comet: 8 };
const masks: Record<string, number> = {
  "harbor-pirate": accent.ink, "spa-farm-glasses": accent.ink, "spa-farm-duck": accent.duck,
  "harbor-gull": accent.gull, "sky-wizard-hat": accent.keepGold, "sky-comet": accent.comet,
  "spring-bee": accent.keepGold, "winter-penguin": accent.keepGold, "uniforms-radio": accent.radio,
  "harbor-lantern": accent.beacon, "forest-snow-squirrel": accent.squirrel, "sky-galaxy": accent.keepGold,
};
const effects = { head: 1, hand: 2, buddy: 3, halo: 4, face: 5, neck: 6, back: 7, trail: 8 };

export const propLight = `
uniform vec4 finish;
uniform vec3 dye;
vec3 propPaint(vec3 rgb) {
  if (finish.x < 0.) return rgb;
  float hi = max(rgb.r, max(rgb.g, rgb.b));
  float lo = min(rgb.r, min(rgb.g, rgb.b));
  float d = hi - lo;
  if (finish.y == ${accent.ink}. && hi < .09) return dye * (.45 + hi * 5.);
  if (hi < .075 || d < hi * .38) return rgb;
  float h = hi == rgb.r ? (rgb.g-rgb.b)/d : hi == rgb.g ? 2.+(rgb.b-rgb.r)/d : 4.+(rgb.r-rgb.g)/d;
  h = mod(h, 6.);
  if (finish.y == ${accent.squirrel}.) {
    bool snow = rgb.r > .95 && rgb.g > .65 && rgb.b < .35;
    bool acorn = h > .36 && h < .58 && lo < .05;
    if (hi < .8 || (!snow && !acorn && h < 5.4)) return rgb;
    return dye;
  }
  if (finish.y == ${accent.radio}.) {
    if (h < 2. || h > 4.5) return rgb;
    return dye * max(.45, hi);
  }
  if (finish.y == ${accent.beacon}. && h > .35 && h < 5.) return rgb;
  if (finish.y == ${accent.keepGold}. && h < 1.3) return rgb;
  if (finish.y == ${accent.duck}. && h > .12 && h < 1.3) return rgb;
  if (finish.y == ${accent.gull}. && h > .2 && h < 2.) return rgb;
  if (finish.y == ${accent.comet}.) return h < 1.3 ? mix(rgb, dye, .78) : rgb;
  float distanceToHue = abs(mod(h - finish.x + 3., 6.) - 3.);
  if (distanceToHue > 1.22 && finish.y != ${accent.gull}.) return rgb;
  return lo + d * dye;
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

// OutputPass applies Three's ACESFilmicToneMapping and sRGB encoding to the entire bloom
// target, even for toneMapped:false. Undo the matrices and solve RRTAndODTFit for its
// positive root. Cap the fit near white (about 2x linear) and keep luminance below bloom.
const undoWorldOutput = `
uniform float toneMappingExposure;
vec3 sceneColor(vec3 display) {
  vec3 linear = sRGBTransferEOTF(vec4(display, 1.)).rgb;
  const mat3 outputMatrix = mat3(
    1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  const mat3 inputMatrix = mat3(
    .59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  vec3 y = clamp(inverse(outputMatrix) * linear, 0., .88);
  vec3 a = 1. - .983729 * y;
  vec3 b = .432951 * y - .0245786;
  vec3 c = .238081 * y + .000090537;
  vec3 fitted = (b + sqrt(b*b + 4.*a*c)) / (2.*a);
  vec3 scene = inverse(inputMatrix) * fitted * (.6 / toneMappingExposure);
  return scene / max(1., luminance(scene));
}`;

export function propMaterial(prop: WorldProp, style: PropFinish) {
  const palette = propPalette(prop.id);
  const dye = style.color === 1 ? palette.first : style.color === 2 ? palette.second : null;
  const effect = effects[prop.slot];
  const material = new ShaderMaterial({
    vertexColors: true, side: DoubleSide, toneMapped: false,
    uniforms: {
      finish: { value: new Vector4(dye ? palette.hue : -1, masks[prop.id] ?? 0, style.level === 3 ? effect : 0, 0) },
      dye: { value: new Color(dye?.rgb ?? 0xffffff) },
    },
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
      void main() { gl_FragColor = vec4(sceneColor(propGlow(lit, localPos)), 1.); }`,
  });
  matchSceneOutput(material);
  return material;
}

// The fragment writes display colors through sceneColor(), so every host shows the same ones.
export function matchSceneOutput(material: ShaderMaterial) {
  material.onBeforeCompile = (shader, renderer) => {
    const bloom = shader.outputColorSpace === LinearSRGBColorSpace && renderer.toneMapping === ACESFilmicToneMapping;
    const output = bloom ? undoWorldOutput : "vec3 sceneColor(vec3 display) { return display; }";
    shader.fragmentShader = output + shader.fragmentShader;
  };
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
