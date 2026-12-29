import {
  Box3, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, type Quaternion, ShaderMaterial, Vector3, Vector4,
} from "three";
import type { OutfitEffect, PropEffect, PropSignature, PropSignatureKit, OutfitProp } from "./contract.js";
import { matchSceneOutput, propPhase } from "./prop-finish.js";

const motions = { orbit: 0, rise: 1, fall: 2, drift: 3, burst: 4, stream: 5 } as const satisfies Record<PropEffect["motion"], number>;
const shapes = {
  star: 0, mote: 1, snow: 2, petal: 3, flame: 4, drop: 5, bubble: 6, feather: 7, leaf: 8, note: 9, bolt: 10,
} as const satisfies Record<PropEffect["spark"], number>;

// The rarity alone decides how much is drawn. Epic has sparks. Legendary adds flashes and a soft glow.
// Mythic turns that glow into turning rays with a ring, and may add a signature.
const tiers: Partial<Record<OutfitProp["rarity"], { sparks: number; size: number; radius: number; glints: number; aura: number }>> = {
  epic: { sparks: 8, size: .074, radius: .2, glints: 0, aura: 0 },
  legendary: { sparks: 15, size: .096, radius: .3, glints: 4, aura: .5 },
  mythic: { sparks: 26, size: .112, radius: .38, glints: 7, aura: 1 },
};
const PERIOD = 7.6;
// Aura rays are the widest layer. Sparks and glints stay inside it.
const REACH = { spark: 1.28, aura: 1.55 };

const sparkVertex = `
uniform vec4 field;
uniform vec4 look;
uniform float clock;
uniform float glints;
varying vec2 at;
varying vec4 tone;
float seed(float i, float k) { return fract(sin(i * 12.9898 + k * 78.233) * 43758.5453); }
void main() {
  float i = position.z;
  float turn = clock / 6.2831853;
  float a = seed(i, 1.), b = seed(i, 2.), c = seed(i, 3.);
  float speed = b > .55 ? 2. : 1.;
  float t = fract(turn * speed + a);
  float around = 6.2831853 * (a + c);
  float r = field.w;
  vec3 p = vec3(0.);
  float size = look.z * (.7 + .6 * c);
  float show = sin(3.14159 * t);
  float spin = 0.;
  if (i < 0.) {
    size = r * ${REACH.aura.toFixed(2)};
    show = .8 + .2 * sin(clock * 2.);
    spin = turn * 6.2831853;
  } else if (i >= glints) {
    // Glints flash in place over the piece itself.
    float lift = 2. * b - 1.;
    p = vec3(cos(around) * sqrt(1. - lift * lift), lift, sin(around) * sqrt(1. - lift * lift)) * r * .62;
    show = pow(max(0., sin(3.14159 * fract(turn * 3. + a))), 5.);
    size = look.z * 2.5;
  } else if (look.x == 0.) {
    float angle = 6.2831853 * (turn * speed + a);
    p = vec3(cos(angle), .55 * (c - .5) + .1 * sin(angle * 2.), sin(angle)) * r * (.86 + .24 * b);
    show = .72 + .28 * sin(clock * 3. + around);
  } else if (look.x == 1. || look.x == 2.) {
    float y = look.x == 1. ? 2. * t - .9 : 1. - 2. * t;
    p = vec3(cos(around) * (.35 + .6 * b), y, sin(around) * (.35 + .6 * b)) * r;
    p.x += .13 * r * sin(clock * 2. + around);
  } else if (look.x == 3.) {
    p = vec3(sin(clock * speed + around), sin(clock * 2. + around * 2.), cos(clock * speed + around * 1.7)) * r * vec3(.95, .7, .95);
    show = .55 + .45 * sin(clock * 3. + around);
  } else if (look.x == 4.) {
    float lift = 2. * b - 1.;
    p = vec3(cos(around) * sqrt(1. - lift * lift), lift, sin(around) * sqrt(1. - lift * lift)) * r * 1.15 * sqrt(t);
    show = min(1., t * 8.) * (1. - t);
  } else {
    p = vec3((a - .5) * 1.1, (b - .5) * .7 - .55 * t, -.2 - 1. * t) * r;
    show = min(1., t * 6.) * (1. - t);
  }
  if (i >= 0. && i < glints && look.y != 0. && look.y != 1.) {
    spin = look.y == 4. || look.y == 5. || look.y == 9. || look.y == 10. ? .25 * sin(clock * 2. + around) : around + 6.2831853 * turn * (c > .5 ? 1. : -1.);
  }
  mat2 rotate = mat2(cos(spin), sin(spin), -sin(spin), cos(spin));
  vec4 view = modelViewMatrix * vec4(field.xyz + p, 1.);
  float grow = length(modelViewMatrix[0].xyz);
  view.xy += rotate * position.xy * size * grow * (i < 0. ? 1. : .55 + .45 * show);
  gl_Position = projectionMatrix * view;
  at = position.xy;
  tone = vec4(i < 0. ? -1. : i >= glints ? 0. : look.y + 1., show, b, spin);
}`;

const sparkFragment = `
uniform vec3 base;
uniform vec3 gleam;
uniform vec4 look;
varying vec2 at;
varying vec4 tone;
float leafShape(vec2 p, float wide) {
  float half_ = wide * sqrt(max(0., 1. - p.y * p.y)) * (.75 - .25 * p.y);
  return smoothstep(.08, -.04, abs(p.x) - half_) * step(abs(p.y), 1.);
}
float bar(vec2 p, vec2 a, vec2 b, float w) {
  vec2 d = b - a;
  return smoothstep(w, w * .45, length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0., 1.)));
}
void main() {
  vec2 p = at;
  float r = length(p);
  float kind = floor(tone.x + .5);
  float alpha = 0.;
  float core = smoothstep(.5, 0., r);
  if (kind < 0.) {
    float angle = atan(p.y, p.x);
    float rays = step(.75, look.w) * (.5 + .5 * sin(angle * 9.) * sin(angle * 5. + 1.3));
    alpha = smoothstep(.95, .1, r) * (.34 * look.w - .05 + .5 * rays * smoothstep(.12, .5, r));
    alpha += .7 * step(.75, look.w) * smoothstep(.05, 0., abs(r - .74)) * (.35 + .65 * rays);
    gl_FragColor = vec4(sceneColor(mix(base, gleam, .7 * rays)), alpha * tone.y);
    return;
  }
  if (kind < 2.) {
    vec2 q = pow(abs(p), vec2(kind < 1. ? .42 : .56));
    alpha = smoothstep(1., .72, q.x + q.y);
    core = max(core, kind < 1. ? .5 : 0.);
  } else if (kind == 2.) {
    alpha = smoothstep(1., .1, r);
  } else if (kind == 3.) {
    float sector = mod(atan(p.y, p.x) + .5236, 1.0472) - .5236;
    vec2 q = r * vec2(cos(sector), abs(sin(sector)));
    alpha = max(bar(q, vec2(0.), vec2(.88, 0.), .13), bar(q, vec2(.48, 0.), vec2(.7, .25), .12));
    core = .5;
  } else if (kind == 4.) {
    alpha = leafShape(vec2(p.x, p.y), .72) * (1. - smoothstep(.16, .0, length(vec2(p.x * 1.6, p.y - 1.))));
    core = .45 * smoothstep(.5, -.8, p.y);
  } else if (kind == 5. || kind == 6.) {
    float w = .52 * smoothstep(1., -.35, p.y) * sqrt(max(0., 1. - pow(max(0., -p.y - .25) / .75, 2.)));
    alpha = smoothstep(.1, -.06, abs(p.x) - w) * step(-1., p.y);
    core = kind == 5. ? smoothstep(.45, 0., length(p + vec2(0., .4))) : .8 * smoothstep(.2, .05, length(p - vec2(-.16, -.35)));
  } else if (kind == 7.) {
    alpha = .85 * smoothstep(.17, .03, abs(r - .8)) + .14 * step(r, .8);
    core = smoothstep(.24, .05, length(p - vec2(-.34, .38)));
    alpha = max(alpha, core);
  } else if (kind == 8.) {
    alpha = leafShape(p, .38) * (.7 + .3 * step(.12, fract((p.y + abs(p.x)) * 3.5)));
    core = smoothstep(.1, .02, abs(p.x));
  } else if (kind == 9.) {
    alpha = leafShape(p, .58);
    core = .7 * smoothstep(.09, .02, abs(p.x));
  } else if (kind == 10.) {
    alpha = max(smoothstep(.36, .24, length((p - vec2(-.24, -.6)) * vec2(.8, 1.))), bar(p, vec2(.02, -.56), vec2(.02, .8), .12));
    alpha = max(alpha, bar(p, vec2(.02, .8), vec2(.5, .36), .16));
  } else {
    alpha = max(bar(p, vec2(.28, .95), vec2(-.2, .08), .19), max(bar(p, vec2(-.24, .1), vec2(.24, .02), .17), bar(p, vec2(.2, .06), vec2(-.26, -.95), .17)));
    core = .6;
  }
  // A deeper rim keeps pale sparks readable on bright paving without bloom.
  float rim = 1. - smoothstep(.45, .95, alpha);
  alpha *= tone.y;
  if (alpha < .02) discard;
  vec3 ink = kind < 1. ? gleam : mix(base, gleam, step(.62, tone.z));
  gl_FragColor = vec4(sceneColor(mix(mix(ink, ink * ink * .72, rim * .85), vec3(1.), core * .62)), alpha);
}`;

const signatureVertex = `
varying vec2 at;
varying vec3 local;
void main() {
  at = uv;
  local = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}`;

const ink = (hex: number) => new Vector3(hex >> 16 & 255, hex >> 8 & 255, hex & 255).divideScalar(255);

function effectMaterial(vertexShader: string, fragmentShader: string, uniforms: ShaderMaterial["uniforms"]) {
  const material = new ShaderMaterial({
    vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, toneMapped: false, side: DoubleSide,
  });
  matchSceneOutput(material);
  // The admiral's avatar draws with its own WebGL context and compiles the same source there.
  material.userData.propEffect = true;
  return material;
}

export function isPropEffect(material: unknown): material is ShaderMaterial {
  return material instanceof ShaderMaterial && material.userData.propEffect === true;
}

export function loadPropSignature(prop: OutfitProp): Promise<PropSignature | undefined> {
  if (prop.rarity !== "mythic" || !prop.effect?.signature) return Promise.resolve(undefined);
  // The shared layers still play when a signature is unavailable.
  return prop.effect.signature().then(module => module.default, () => undefined);
}

function signatureMaterial(clocks: { material: ShaderMaterial; period: number }[]): PropSignatureKit["material"] {
  return ({ fragment, period, glow = false }) => {
    const made = effectMaterial(signatureVertex, `
      uniform float clock;
      varying vec2 at;
      varying vec3 local;
      ${fragment}
      void main() {
        vec4 shade = effect(at, local, clock);
        if (shade.a < .01) discard;
        gl_FragColor = vec4(sceneColor(clamp(${glow ? "mix(shade.rgb, vec3(1.), .35 * shade.a)" : "shade.rgb"}, 0., 1.)), shade.a);
      }`, { clock: { value: 0 } });
    clocks.push({ material: made, period });
    return made;
  };
}

export function createOutfitEffect(create: OutfitEffect) {
  const clocks: { material: ShaderMaterial; period: number }[] = [];
  const effect = create(signatureMaterial(clocks));
  let start: number | undefined;
  return {
    node: effect.node,
    update(time: number, loop: number, reduced: boolean, desktop: boolean, lift: number, yaw: number,
      groundRotation: Quaternion | undefined) {
      start ??= time;
      // The first frame in a looping portrait must also follow its last frame.
      const elapsed = loop ? time : time - start;
      const phase = (period: number) => reduced ? 0 : propPhase(elapsed, loop, period);
      for (const { material, period } of clocks) material.uniforms.clock!.value = phase(period) % (Math.PI * 2);
      effect.update({ reduced, phase, elapsed, loop, desktop, lift, yaw, groundRotation });
    },
    dispose() {
      effect.node.removeFromParent();
      effect.dispose();
      for (const { material } of clocks) material.dispose();
    },
  };
}

/** `model` must be posed but not yet animated. Add `node` beside it so finishes cannot repaint the effect. */
export function createPropEffect(prop: OutfitProp, model: Box3, signature?: PropSignature) {
  const { effect } = prop;
  const tier = tiers[prop.rarity];
  if (!effect || !tier || model.isEmpty()) return null;
  const node = new Group();
  const size = model.getSize(new Vector3());
  const center = effect.center ? new Vector3(...effect.center) : model.getCenter(new Vector3());
  const radius = Math.min(.62, Math.max(tier.radius, effect.radius ?? size.length() * .5));
  const total = tier.sparks + tier.glints;
  const corners: number[] = [];
  const index: number[] = [];
  for (let i = tier.aura ? -1 : 0; i < total; i++) {
    const first = corners.length / 3;
    corners.push(-1, -1, i, 1, -1, i, 1, 1, i, -1, 1, i);
    index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(corners, 3));
  geometry.setIndex(index);
  const colors = [ink(effect.colors[0]), ink(effect.colors[1])] as const;
  const material = effectMaterial(sparkVertex, sparkFragment, {
    field: { value: new Vector4(center.x, center.y, center.z, radius) },
    look: { value: new Vector4(motions[effect.motion], shapes[effect.spark], tier.size * Math.min(1.25, Math.max(.8, radius / .4)), tier.aura) },
    glints: { value: tier.sparks },
    clock: { value: 0 },
    base: { value: colors[0] },
    gleam: { value: colors[1] },
  });
  const sparks = new Mesh(geometry, material);
  // Corners are expanded in the vertex shader.
  sparks.frustumCulled = false;
  sparks.renderOrder = 1;
  node.add(sparks);

  const clocks = [{ material, period: PERIOD }];
  const kit: PropSignatureKit = { colors: effect.colors, material: signatureMaterial(clocks) };
  const extra = signature?.(kit);
  if (extra) {
    extra.node.traverse(child => { child.renderOrder = 2; });
    node.add(extra.node);
  }

  const reach = radius * (tier.aura ? REACH.aura : REACH.spark) + tier.size;
  const bounds = new Box3().setFromCenterAndSize(center, new Vector3(reach, reach, reach).multiplyScalar(2));
  if (extra) bounds.expandByPoint(new Vector3().setScalar(extra.reach)).expandByPoint(new Vector3().setScalar(-extra.reach));
  return {
    node,
    bounds,
    update(time: number, reduced: boolean, loop = 0) {
      const phase = (period: number) => reduced ? 0 : propPhase(time, loop, period);
      for (const { material: { uniforms }, period } of clocks) uniforms.clock!.value = phase(period) % (Math.PI * 2);
      extra?.update?.({ reduced, phase });
    },
    dispose() {
      node.removeFromParent();
      extra?.dispose();
      geometry.dispose();
      for (const entry of clocks) entry.material.dispose();
    },
  };
}
