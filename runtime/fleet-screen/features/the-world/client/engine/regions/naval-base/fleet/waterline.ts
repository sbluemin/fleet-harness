import {
  BufferGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshStandardMaterial,
  QuadraticBezierCurve3, Quaternion, ShaderMaterial, TubeGeometry, Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../../water-shaders.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { NAVAL_BASE_LAYOUT as layout } from "../layout.js";

// Three-strand lines. The lay is shaded, so a rope needs few triangles, and the
// diameter grows into the spliced eye at each end.
function rope(curve: QuadraticBezierCurve3, radius: number) {
  const geometry = new TubeGeometry(curve, 20, radius, 6);
  const uv = geometry.getAttribute("uv");
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const length = curve.getLength();
  for (let i = 0; i < uv.count; i++) {
    const metres = uv.getX(i) * length;
    const splice = Math.max(0, 1 - Math.min(metres, length - metres) / 1.3) * 0.5 * radius;
    position.setXYZ(i, position.getX(i) + normal.getX(i) * splice, position.getY(i) + normal.getY(i) * splice, position.getZ(i) + normal.getZ(i) * splice);
    uv.setX(i, metres);
  }
  return geometry;
}

export function moorings() {
  const carrier = layout.carriers.find(c => c.id === "center")!;
  const pier = layout.pier;
  const pieces: BufferGeometry[] = [];
  function tint(geometry: BufferGeometry, color: readonly [number, number, number]) {
    const colors = new Float32Array(geometry.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i++) colors[i] = color[i % 3]!;
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    pieces.push(geometry);
  }
  const manila = [0.25, 0.165, 0.09] as const;
  for (const [dx, targetX] of [[-65, pier.lookout.x1 - 1], [-42, pier.x + 36], [-11, pier.end.x]] as const) {
    for (const side of [-1, 1]) {
      const start = new Vector3(carrier.x + dx + side * 0.65, layout.carrier.waterY + 6.53, carrier.z - 17);
      const end = new Vector3(targetX + side * 0.23, pier.y, dx === -65 ? pier.lookout.z1 : pier.deck.z1);
      const midpoint = start.clone().lerp(end, 0.55);
      // The weather line hangs slacker than its partner.
      midpoint.y -= side < 0 ? 1.6 : 2.3;
      const line = new QuadraticBezierCurve3(start, midpoint, end);
      tint(rope(line, 0.1), manila);
      // A conical rat guard rides each line below the hull.
      const guard = new CylinderGeometry(0.13, 0.46, 0.34, 12);
      guard.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), line.getTangentAt(0.24)));
      guard.translate(...line.getPointAt(0.24).toArray());
      // A negative length tells the shader to leave the guard plain.
      const uv = guard.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setX(i, -1);
      tint(guard.toNonIndexed(), [0.46, 0.5, 0.49]);
    }
  }
  const flat = pieces.map(piece => piece.index ? piece.toNonIndexed() : piece);
  const geometry = mergeGeometries(flat);
  for (const piece of [...pieces, ...flat]) piece.dispose();
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  material.customProgramCacheKey = () => "naval-laid-rope";
  material.onBeforeCompile = shader => {
    shader.vertexShader = "varying vec2 lay;\n" + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nlay = uv;");
    shader.fragmentShader = "varying vec2 lay;\n" + shader.fragmentShader.replace("#include <color_fragment>", `
      #include <color_fragment>
      if (lay.x >= 0.) {
        float turn = lay.x * 1.7 + lay.y * 3.;
        float soften = 1. - smoothstep(.15, .6, fwidth(turn));
        float strand = abs(sin(3.14159 * turn));
        diffuseColor.rgb *= mix(.86, .4 + .8 * strand, soften) * (.9 + .16 * sin(lay.x * .8));
      }`);
  };
  return new Mesh(geometry, material);
}

// The strips follow the waterplane sections, including the tapered bows.
// u runs in metres along the hull. v measures distance from the wet edge.
export function waterline(ctx: SceneContext) {
  const vertices: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  function strip(x: number, z: number, yaw: number, stations: readonly number[][]) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    for (const side of [-1, 1]) {
      const base = vertices.length / 3;
      stations.forEach(([dx = 0, halfWidth = 0], i) => {
        for (const v of [-0.3, 4.8]) {
          const dz = side * (halfWidth + v);
          vertices.push(x + c * dx + s * dz, layout.carrier.waterY + 0.06, z - s * dx + c * dz);
          uv.push(dx, v);
        }
        if (i > 0) {
          const j = base + i * 2;
          indices.push(j - 2, j - 1, j, j, j - 1, j + 1);
        }
      });
    }
  }
  for (const b of layout.carriers) {
    strip(b.x, b.z, b.rotationY, [[-102, 10.4], [-90, 14.3], [-69, 14.6], [44, 14.6],
      [69, 12.7], [84, 10], [97, 5.6], [102, 1.1]]);
  }
  for (const b of layout.destroyers) strip(b.x, b.z, 0, [[-45, 3.5], [-35, 5], [20, 5], [36, 3], [45, 0.2]]);
  for (const b of layout.submarines) strip(b.x, b.z, 0, [[-28, 1], [-18, 3], [20, 3], [32, 1.5]]);

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
    uniforms: { time: ctx.core.windTimeUniform, night: ctx.core.meadowNightUniform, motion: { value: 1 } },
    vertexShader: `
      varying vec2 along;
      varying vec3 world;
      void main() {
        along = uv;
        world = (modelMatrix * vec4(position, 1.)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 along;
      varying vec3 world;
      uniform float time, night, motion;
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}
      void main() {
        float t = time * motion;
        float x = along.x;
        // Fine foam clings to the hull, then breaks up on the returning wave.
        float dist = distance(cameraPosition, world);
        float detail = 1. - smoothstep(35., 125., dist);
        float v = along.y + .12 * sin(2.1*x + t);
        float ripple = sin(9.*v - 1.2*t + .5*sin(1.4*x));
        float foam = .16 * exp(-max(v, 0.) * 3.);
        if (detail > 0.) {
          WaterRipples w = waterRipples(vec2(-x, v), t, dist);
          float lap = v + .23 * w.swell;
          float bubbles = smoothstep(-.28, .64, w.fleck + .5 * w.swell);
          float lace = waterWash(.98 - .39 * lap, w);
          foam += detail * (lace + .52 * bubbles * exp(-abs(lap) * 2.6));
          ripple = mix(ripple, w.swell, .42 * detail);
        }
        float glint = pow(max(0., cos(1.047*x + .83*ripple + .44*sin(4.*v - t))), 7.) * (.55 + .45*ripple);
        float reach = 3. + 1.7*sin(.43*x + .8);
        float light = night * (.47+.43*sin(.56*x)) * glint * (1.-smoothstep(.2,reach,v));
        gl_FragColor = vec4(mix(vec3(.59,.91,.96), vec3(1.,.62,.28), light),
          clamp(foam * (1.-.54*night) + .45*light, 0., 1.));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  material.onBeforeRender = () => {
    material.uniforms["motion"]!.value = ctx.core.options?.isReducedMotion?.() ? 0 : 1;
  };
  return new Mesh(geometry, material);
}
