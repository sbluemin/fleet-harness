import { BufferGeometry, Float32BufferAttribute, Group, Mesh, PlaneGeometry } from "three";
import type { OutfitEffect } from "../../contract.js";

const TURN = Math.PI * 2;

// Thin amber edges keep the bearings legible against pale stone as well as grass.
const chartInk = `vec4 effect(vec2 uv, vec3 p, float clock) {
  vec2 q = uv * 2. - 1.;
  float r = length(q);
  float a = atan(q.y, q.x + 1e-6);
  float w = clamp(.5 * fwidth(r), .003, .026);
  // A compass rose with longer points at the four cardinal bearings.
  float turn = 6.2831853;
  float spoke = mod(a + turn / 16., turn / 8.) - turn / 16.;
  float tip = cos(4. * (a - spoke)) > 0. ? .94 : .67;
  vec2 ray = vec2(cos(spoke), sin(spoke)) * r;
  float width = .092 * min((ray.x - .19) / .22, (tip - ray.x) / (tip - .41));
  float rose = abs(ray.y) - width;
  float rims = min(abs(r - .85) - .018, min(abs(r - .61) - .011, abs(r - .33) - .012));
  float marks = max(abs(r - .732) - .046, abs(sin(24. * a)) * .032 - .011);
  float line = min(rose, min(rims, marks));
  float glint = pow(.5 + .5 * cos(2. * a - clock), 8.);
  vec3 paint = mix(vec3(1., .64, .035), vec3(1., .96, .57),
                   max(glint, rose < 0. && spoke > 0. ? .95 : .2));
  float ink = 1. - smoothstep(-w, w, line);
  float border = 1. - smoothstep(.008 - w, .008 + w, line);
  float halo = .35 * exp(-24. * max(0., line));
  return vec4(mix(vec3(.53, .235, .018), paint, ink), max(.99 * border, halo));
}`;

// The rocket and its falling trails share a mesh. UV.x measures the flight from
// launch (-1) to ignition (0) and then the distance along each expanding ray.
function saluteGeometry() {
  const points: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  for (let i = -1; i < 18; i++) {
    const a = TURN * i / 18;
    const radius = .36 + .095 * Math.cos(2.6 * i);
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      const x = i < 0 ? -.26 * (1 - t) ** 2 : Math.cos(a) * t * radius;
      const y = i < 0 ? -1.28 * (1 - t) ** 1.5 : Math.sin(a) * t * radius - .14 * t * t;
      const z = i < 0 ? 0 : .21 * Math.sin(5 * a) * t;
      const first = points.length / 3;
      for (const side of [-1, 1]) {
        const width = side * (i < 0 ? .04 : .042 + .018 * t);
        points.push(x + width * (i < 0 ? 1 : -Math.sin(a)), y + width * (i < 0 ? 0 : Math.cos(a)), z);
        uv.push(i < 0 ? t - 1 : t, (side + 1) / 2);
      }
      if (k < 10) indices.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  return geometry;
}

const salute: OutfitEffect = material => {
  const node = new Group();
  const chart = new Mesh(new PlaneGeometry(2.34, 2.34).rotateX(-Math.PI / 2), material({
    fragment: chartInk, period: 6,
  }));
  chart.renderOrder = 5;
  const fire = new Mesh(saluteGeometry(), material({
    period: 6,
    fragment: `
      uniform float age;
      vec4 effect(vec2 uv, vec3 p, float clock) {
        float f = clamp(age / 1.15, 0., 1.);
        float front = age < 0. ? age / .45 : f * (2. - f);
        float d = front - uv.x;
        float across = abs(uv.y * 2. - 1.);
        float head = 1. - smoothstep(.015, .105, abs(d));
        float tail = smoothstep(-.025, .02, d) * (1. - smoothstep(.04, .48, d));
        float fade = 1. - smoothstep(.61, 1.15, age);
        float strength = max(head, tail * .83);
        float alpha = (1. - smoothstep(.08, .91, across)) * strength * fade;
        vec3 tint = mix(vec3(1., .5, .015), vec3(1., 1., .72), strength * (1. - across));
        return vec4(tint, alpha);
      }`,
  }));
  const age = { value: 0 };
  fire.material.uniforms["age"] = age;
  fire.renderOrder = 3;
  node.add(chart, fire);
  return {
    node,
    update({ phase, elapsed, loop, desktop, reduced, yaw, groundRotation, lift }) {
      // Stay on the shadow plane as the wearer turns. Hide the chart in flight.
      chart.visible = lift < .26;
      chart.position.y = -.564 - lift;
      chart.rotation.set(0, -yaw, 0);
      if (groundRotation) chart.quaternion.multiply(groundRotation);
      chart.rotateY(phase(42));
      const t = reduced || loop ? 1 : Math.min(1, elapsed / .76);
      chart.scale.setScalar(1 + (t - 1) ** 2 * (2.9 * t - 1));

      const interval = desktop ? 5 : 3;
      const beat = phase(2 * interval) / Math.PI % 2;
      const side = beat < 1 ? -1 : 1;
      age.value = (beat % 1) * interval - .76;
      fire.visible = !reduced && age.value >= -.45 && age.value < 1.15;
      fire.position.set(side * 1.14, .71, -.22);
      fire.scale.x = side;
    },
    dispose() {
      chart.geometry.dispose();
      fire.geometry.dispose();
    },
  };
};

export default salute;
