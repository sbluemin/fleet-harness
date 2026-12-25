import { CircleGeometry, Color, InstancedMesh, LatheGeometry, Object3D, PlaneGeometry, ShaderMaterial, Vector2 } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { POOLS, random } from "./springs-layout.js";

export function bathWater(ctx: RegionStageContext, clock: { value: number }): InstancedMesh {
  const material = new ShaderMaterial({
    uniforms: { uClock: clock, uNight: ctx.uniforms.uNight, uSunset: ctx.uniforms.uSunset },
    vertexShader: /* glsl */ `
      varying vec2 vOffset;
      varying float vRadius;
      varying float vHeight;
      void main() {
        vHeight = instanceMatrix[3].y;
        vRadius = instanceMatrix[0].x;
        vOffset = vec2(position.x, -position.y) * vRadius;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vOffset;
      varying float vRadius;
      varying float vHeight;
      uniform float uClock;
      uniform float uNight;
      uniform float uSunset;
      void main() {
        vec2 p = vOffset;
        float t = uClock * .84;
        float wave = sin(1.8*p.x + t + sin(p.y - t)) * cos(p.y*2.2 + .4*t);
        float shore = length(p) / vRadius + .014 * wave;
        vec3 deep = mix(vec3(.008, .45, .53), vec3(.012, .56, .33), (vHeight - 2.) / 6.);
        vec3 col = mix(deep, vec3(.26, .95, .79), smoothstep(.42, .99, shore + .075 * wave));
        col *= 1. + .048 * wave;
        // The bamboo spout lands 2.3 m in from the east bank.
        float d = distance(p, vec2(vRadius - 2.3, 0.));
        float rings = smoothstep(.87, .99, sin(d * 9. - t * 5. + .2 * wave)) * (1. - smoothstep(.3, 2.7, d));
        float light = sin(p.y * 6. + t + sin(p.x * 2.)) * sin(2. * p.x - t + wave);
        float flecks = smoothstep(.82, 1., light);
        float shade = smoothstep(2.8, 3.4, p.y) * (1. - smoothstep(4.4, 5.5, abs(p.x)));
        col *= 1. - .32 * shade * (1. - step(3., vHeight));
        float foam = smoothstep(.92, .99, shore) + .7 * rings + .5 * flecks + 1. - smoothstep(.08, .37, d);
        col = mix(col, vec3(.93, 1., .94), clamp(foam, 0., .91));
        col = mix(col, vec3(1., .53, .21), .22 * uSunset);
        col *= mix(vec3(1.), vec3(.18, .27, .39), uNight);
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new InstancedMesh(new CircleGeometry(1, 64), material, POOLS.length);
  const pose = new Object3D();
  pose.rotation.x = -Math.PI / 2;
  POOLS.forEach(({ x, z, level, r }, i) => {
    pose.position.set(x, level, z);
    pose.scale.setScalar(r);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
  });
  return mesh;
}

export function steam(ctx: RegionStageContext, clock: { value: number }): InstancedMesh {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uClock: clock, uNight: ctx.uniforms.uNight, uSnow: ctx.uniforms.uSnow },
    vertexShader: /* glsl */ `
      uniform float uClock;
      varying vec2 vPoint;
      varying float vTime;
      void main() {
        vec4 center = modelViewMatrix * instanceMatrix[3];
        vTime = uClock * .72 + instanceMatrix[3].x;
        vPoint = uv;
        float h = instanceMatrix[1].y;
        float rise = uv.y * h;
        center.y += rise;
        center.x += position.x * instanceMatrix[0].x + rise * (.15 + .08 * sin(vTime));
        gl_Position = projectionMatrix * center;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vPoint;
      varying float vTime;
      uniform float uSnow;
      uniform float uNight;
      void main() {
        float y = vPoint.y;
        float phase = y * 9. - vTime;
        float x = vPoint.x - .5 + .072 * sin(phase) + .043 * sin(phase * 1.5 + 2.);
        float w = .15 + .21 * y + .04 * cos(phase * 2.1);
        float density = 1. - smoothstep(.0, w, abs(x));
        density *= smoothstep(.0, .11, y) * (1. - smoothstep(.18, 1., y));
        density *= .74 + .26 * sin(phase * 1.8 + 11. * x);
        // Soft blue edges remain visible against a white snow bank.
        vec3 edge = mix(vec3(1.), vec3(.27, .66, .79), uSnow);
        vec3 tint = mix(edge, vec3(1.35), smoothstep(.12, .44, density));
        tint = mix(tint, vec3(.48, .76, 1.), uNight);
        gl_FragColor = vec4(tint, density * (.65 + .27 * uSnow - .37 * uNight));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const count = 12;
  const mesh = new InstancedMesh(new PlaneGeometry(), material, POOLS.length * count);
  const pose = new Object3D();
  POOLS.forEach(({ x, z, level, r }, i) => {
    for (let j = 0; j < count; j++) {
      const a = j * 2.4 + i, d = r * (0.16 + 0.62 * random(j + 13 * i));
      const dz = Math.sin(a) * d;
      pose.position.set(x + Math.cos(a) * d, level, z + (i === 0 ? Math.min(2.3, dz) : dz));
      pose.scale.set(4 + 3 * random(j), 5 + 8 * random(j + 35), 1);
      pose.updateMatrix();
      mesh.setMatrixAt(i * count + j, pose.matrix);
    }
  });
  mesh.computeBoundingSphere();
  mesh.boundingSphere!.radius += 13;
  return mesh;
}

// A tapered curl keeps the steam legible at a distance without compiling
// the animated, transparent material when the world first opens.
export function distantSteam(ctx: RegionStageContext): InstancedMesh {
  const profile = Array.from({ length: 11 }, (_, i) => new Vector2(0.46 * Math.sin(i * Math.PI / 10), i));
  const geometry = new LatheGeometry(profile, 4);
  const pos = geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    pos.setX(i, pos.getX(i) + 0.64 * Math.sin(y * 0.72) + y * 0.16);
  }
  geometry.computeVertexNormals();
  const mesh = new InstancedMesh(geometry, ctx.materials.accent, 3 * POOLS.length);
  const pose = new Object3D();
  const tint = new Color(0xd8ffff);
  POOLS.forEach(({ x, z, level }, i) => {
    for (let j = 0; j < 3; j++) {
      pose.position.set(x + (j - 1) * 3, level, z);
      pose.scale.y = j === 1 ? 1.52 : 1.13;
      pose.updateMatrix();
      mesh.setMatrixAt(3 * i + j, pose.matrix);
      mesh.setColorAt(3 * i + j, tint);
    }
  });
  return mesh;
}
