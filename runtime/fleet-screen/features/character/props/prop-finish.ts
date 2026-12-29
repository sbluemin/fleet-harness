import { ACESFilmicToneMapping, Color, DoubleSide, LinearSRGBColorSpace, Mesh, type Object3D, ShaderMaterial, Vector4 } from "three";
import type { PropFinish } from "./prop-outfit.js";
import type { OutfitProp } from "./contract.js";
import type { WorldPropLevel } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { propPalette } from "./prop-palette.js";
import { getOutfitProp } from "./catalog.js";

// Masks protect defining details that overlap the main pigment in hue.
const accent = { radio: 1, beacon: 2, squirrel: 3, keepGold: 4, ink: 5, duck: 6, gull: 7, comet: 8 };
const masks: Record<string, number> = {
  "harbor-pirate": accent.ink, "spa-farm-glasses": accent.ink, "spa-farm-duck": accent.duck,
  "harbor-gull": accent.gull, "sky-wizard-hat": accent.keepGold, "sky-comet": accent.comet,
  "spring-bee": accent.keepGold, "winter-penguin": accent.keepGold, "uniforms-radio": accent.radio,
  "harbor-lantern": accent.beacon, "forest-snow-squirrel": accent.squirrel, "sky-galaxy": accent.keepGold,
};
const effects = { head: 1, hand: 2, buddy: 3, halo: 4, face: 5, neck: 6, back: 7, trail: 8 };

// Every host compiles these two sources. The admiral's avatar adds the declarations Three supplies.
// COLOR_0 alpha carries (material + shade) / 16. Older models store 1 and keep the plain finish.
export const PROP_MATERIALS = [
  "matte", "metal", "brushed", "glass", "gem", "cloth", "knit", "fur",
  "wood", "leather", "glaze", "leaf", "stone", "pearl", "ice", "glow",
] as const;
const kind = Object.fromEntries(PROP_MATERIALS.map((name, i) => [name, i])) as Record<typeof PROP_MATERIALS[number], number>;
const PLAIN = PROP_MATERIALS.length;

export const propVertex = `
uniform vec4 finish;
uniform vec3 dye;
varying vec4 tint;
varying vec3 localPos;
varying vec3 worldPos;
varying vec3 worldNormal;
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
void main() {
  vec4 at = modelMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * viewMatrix * at;
  worldPos = at.xyz;
  worldNormal = normalize(mat3(modelMatrix) * normal);
  localPos = position;
#ifdef USE_COLOR_ALPHA
  tint = vec4(propPaint(color.rgb), color.a);
#else
  tint = vec4(propPaint(color), 1.);
#endif
}`;

// Roughness, metalness, reflectance at normal incidence, sheen. The last row is the plain finish.
const looks = `const vec4 looks[${PLAIN + 1}] = vec4[${PLAIN + 1}](
  vec4(.7,0.,.03,0.), vec4(.14,1.,.6,0.), vec4(.42,1.,.6,0.), vec4(.05,0.,.05,0.), vec4(.07,0.,.12,0.),
  vec4(.9,0.,.01,.42), vec4(.95,0.,0.,.5), vec4(1.,0.,0.,.6), vec4(.45,0.,.035,0.), vec4(.36,0.,.05,.08),
  vec4(.1,0.,.055,0.), vec4(.5,0.,.035,.12), vec4(.85,0.,.02,0.), vec4(.2,0.,.1,.12), vec4(.14,0.,.06,.2),
  vec4(1.,0.,0.,0.), vec4(1.,0.,0.,0.));`;

export const propFragment = `
uniform float night;
varying vec4 tint;
varying vec3 localPos;
varying vec3 worldPos;
varying vec3 worldNormal;
${looks}
const vec3 keyDir = vec3(.3590, .7628, .5384);
float cellHash(vec3 p) {
  p = fract(p * .3183099 + .1) * 17.;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float cloud(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(mix(cellHash(i), cellHash(i + vec3(1,0,0)), f.x), mix(cellHash(i + vec3(0,1,0)), cellHash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(cellHash(i + vec3(0,0,1)), cellHash(i + vec3(1,0,1)), f.x), mix(cellHash(i + vec3(0,1,1)), cellHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// A small studio around the piece: warm floor, bright horizon, blue sky and two soft lamps.
vec3 studio(vec3 r, float rough) {
  float blur = .05 + .8 * rough;
  vec3 c = mix(vec3(.2,.16,.15), vec3(.62,.76,.98), smoothstep(-blur, blur, r.y));
  c += vec3(.5,.45,.38) * exp(-pow((r.y - .06) / (.13 + blur * .6), 2.)) * (1. - .55 * rough);
  float edge = .03 + .5 * rough;
  c += vec3(1.25,1.18,1.04) * smoothstep(.86 - edge, .86 + edge * .5, dot(r, keyDir)) * (1. - .5 * rough);
  return c + vec3(.4,.5,.62) * smoothstep(.9 - edge, .9 + edge * .5, dot(r, vec3(-.78,.35,.52))) * (1. - .5 * rough);
}
// Height in x, tint strength in y, relief in z. The pattern fades before it gets finer than a pixel.
vec3 grain(int k, vec3 p, vec3 n, float px) {
  vec3 a = abs(n);
  vec2 uv = a.y > max(a.x, a.z) ? p.xz : a.x > a.z ? p.zy : p.xy;
  float h = .5, amount = 0., relief = 0., rate = 1.;
  if (k == ${kind.brushed}) {
    rate = 90.; amount = .22; relief = .0009;
    h = cloud(p * vec3(9., 90., 9.));
  } else if (k == ${kind.cloth}) {
    rate = 54.; amount = .3; relief = .0026;
    vec2 q = uv * rate;
    float over = step(.5, fract((floor(q.x) + floor(q.y)) * .5));
    vec2 t = abs(fract(q) - .5) * 2.;
    t = mix(t, t.yx, over);
    h = (1. - t.x * t.x) * (1. - .9 * pow(t.y, 6.));
  } else if (k == ${kind.knit}) {
    rate = 21.; amount = .42; relief = .009;
    vec2 q = uv * vec2(rate, rate * 1.15);
    float side = abs(fract(q.x) - .5) * 2.;
    float row = abs(fract(q.y + side * .75) - .5) * 2.;
    h = (1. - row * row) * (.45 + .55 * sin(3.14159 * min(side * 1.15, 1.)));
  } else if (k == ${kind.fur}) {
    rate = 70.; amount = 1.05; relief = .010;
    vec3 q = p + .06 * (vec3(cloud(p * 13.), cloud(p * 13. + 7.), cloud(p * 13. + 19.)) - .5);
    h = .6 * cloud(q * vec3(70., 14., 70.)) + .4 * cloud(q * vec3(24., 8., 24.) + 5.);
  } else if (k == ${kind.wood}) {
    rate = 44.; amount = .5; relief = .0022;
    float ring = cloud(p * vec3(15., 2.5, 15.)) * 5.;
    h = .55 * (.5 + .5 * sin(ring * 6.2832)) + .45 * cloud(p * vec3(44., 6., 44.));
  } else if (k == ${kind.leather}) {
    rate = 64.; amount = .2; relief = .0008;
    h = smoothstep(.0, .5, abs(cloud(p * 64.) - .5) * 2.) * .6 + .4 * cloud(p * 8.);
  } else if (k == ${kind.leaf}) {
    rate = 32.; amount = .2; relief = .0015;
    h = .5 * cloud(p * 32.) + .5 * cloud(p * 8.);
  } else if (k == ${kind.stone}) {
    rate = 48.; amount = .4; relief = .005;
    h = .6 * cloud(p * 17.) + .4 * cloud(p * 48.);
  } else if (k == ${kind.ice}) {
    rate = 12.; amount = .3; relief = .002;
    h = 1. - abs(cloud(p * 12.) - .5) * 2.;
  }
  return vec3(h, vec2(amount, relief) * (1. - smoothstep(.3, .85, px * rate)));
}
vec3 propLit() {
  float code = tint.a * 16.;
  int k = int(min(floor(code + .0005), ${PLAIN}.));
  float ao = k == ${PLAIN} ? 1. : clamp((fract(code) - .02) / .96, 0., 1.);
  vec3 paint = tint.rgb;
  vec3 n = normalize(worldNormal);
  vec3 eye = normalize(cameraPosition - worldPos);
  if (dot(n, eye) < -.25) n = -n;
  vec3 dusk = mix(vec3(1.), vec3(.43,.49,.67), night);
  if (k == ${PLAIN}) return pow(paint * dusk * (.56 + .66 * max(0., dot(n, keyDir))), vec3(.4545));

  vec4 look = looks[k];
  vec3 dx = dFdx(worldPos), dy = dFdy(worldPos);
  vec3 lx = dFdx(localPos), ly = dFdy(localPos);
  vec3 g = grain(k, localPos, n, max(length(lx), length(ly)));
  paint *= 1. + g.y * (g.x - .5);
  // Relief from screen derivatives needs neither UVs nor tangents.
  float height = g.x * g.z * length(dx) / max(length(lx), 1e-6);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1);
  // Patterns jump where they change plane. Cap the slope so the jump does not draw a dashed line.
  float steep = .75 * length(dx), steepY = .75 * length(dy);
  vec3 bent = abs(det) * n - sign(det) * (clamp(dFdx(height), -steep, steep) * r1 + clamp(dFdy(height), -steepY, steepY) * r2);
  if (g.z > 0. && dot(bent, bent) > 1e-20) n = normalize(bent);

  float rough = look.x;
  float ndv = clamp(dot(n, eye), 0., 1.);
  float edge = pow(1. - ndv, 4.);
  float turn = dot(n, keyDir);
  bool soft = k == ${kind.fur} || k == ${kind.leaf} || k == ${kind.ice};
  float key = soft ? max(0., (turn + .45) / 1.45) : k == ${kind.cloth} || k == ${kind.knit} ? max(0., (turn + .2) / 1.2) : max(0., turn);
  vec3 sky = mix(vec3(.43,.40,.39), vec3(.63,.67,.74), .5 + .5 * n.y);
  float shade = .25 + .75 * ao;
  vec3 bounce = reflect(-eye, n);
  vec3 mirror = studio(bounce, rough) * (.3 + .7 * ao);
  float spark = pow(max(0., dot(n, normalize(keyDir + eye))), exp2(1. + 9. * (1. - rough))) * (1. - rough) * ao;
  vec3 c;
  if (k == ${kind.glow}) {
    c = paint * (1.08 + .22 * ndv);
  } else if (look.y > .5) {
    c = paint * mix(vec3(1.), paint, .22) * (mirror * sqrt(mirror) * 1.35 + .08) + mix(paint, vec3(1.), .45) * (spark * .9 + edge * .3 * shade);
  } else {
    c = paint * (sky * shade + .68 * key * mix(1., ao, .5));
    if (k == ${kind.glass} || k == ${kind.gem}) {
      // The piece stays opaque. Light bent through it gives the depth.
      vec3 inside = refract(-eye, n, k == ${kind.glass} ? .72 : .5);
      float facet = k == ${kind.gem} ? .5 + .5 * sin(dot(inside, vec3(13., 9., 17.))) : .5;
      c = paint * (.42 + .95 * dot(studio(inside, .3), vec3(.3333))) * (.55 + .9 * facet) * shade + paint * paint * .45 * (1. - ndv);
    } else if (k == ${kind.leaf} || k == ${kind.ice}) {
      c += paint * (.26 * max(0., -turn) + .2 * (1. - ndv)) * shade;
    } else if (k == ${kind.pearl}) {
      c = mix(c, c * (.75 + .6 * cos(6.2832 * (ndv * 1.15 + vec3(0., .33, .67)))), .32) + .04;
    }
    c += mirror * (look.z + (1. - look.z) * edge * (1. - rough) * .75) + vec3(1.,.96,.88) * spark * .8;
    c *= 1. - .16 * smoothstep(.55, 1., min(paint.r, min(paint.g, paint.b)));
    float rim = pow(1. - ndv, 2.4);
    c += mix(paint, vec3(1.), .3) * sky * shade * look.w * rim;
  }
  if (k != ${kind.glow}) c *= dusk;
  return pow(max(c, 0.), vec3(.4545));
}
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
}
void main() { gl_FragColor = vec4(sceneColor(propGlow(propLit(), localPos)), 1.); }`;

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

export function propMaterial(prop: OutfitProp, style: PropFinish) {
  const palette = propPalette(prop.id);
  const dye = style.color === 1 ? palette.first : style.color === 2 ? palette.second : null;
  const effect = effects[prop.slot];
  const material = new ShaderMaterial({
    vertexColors: true, side: DoubleSide, toneMapped: false,
    uniforms: {
      finish: { value: new Vector4(dye ? palette.hue : -1, masks[prop.id] ?? 0, style.level === 3 ? effect : 0, 0) },
      dye: { value: new Color(dye?.rgb ?? 0xffffff) },
      night: { value: 0 },
    },
    vertexShader: propVertex, fragmentShader: propFragment,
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
  const prop = getOutfitProp(id);
  if (!prop) return { update(_time: number, _reduced: boolean, _loop?: number, _night?: number) {}, dispose() {} };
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
    update(time: number, reduced: boolean, loop = 0, night = 0) {
      material.uniforms.night!.value = night;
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
