import {
  Color, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, OctahedronGeometry,
} from "three";

interface Burst {
  x: number;
  y: number;
  z: number;
  age: number;
  kind: "firework" | "splash" | "muzzle";
  color: number;
}

const palette = [0xff427f, 0x35fbff, 0xffb020, 0xbf83ff, 0x69ffac];

/** 한 번의 인스턴스 제출로 불꽃과 그 꼬리를 그린다. 연기는 별도 반투명 묶음이다. */
export function createFireworks(parent: Group) {
  const sparks = new InstancedMesh(new OctahedronGeometry(1),
    new MeshBasicMaterial({ toneMapped: false }), 2048);
  const smoke = new InstancedMesh(new IcosahedronGeometry(1),
    new MeshBasicMaterial({ color: 0xfff7df, transparent: true, depthWrite: false }), 10);
  sparks.frustumCulled = smoke.frustumCulled = false;
  parent.add(sparks, smoke);
  const matrix = new Matrix4();
  const color = new Color();
  const bursts: Burst[] = [];
  let next = 0;

  function launch(kind: Burst["kind"], x: number, y: number, z: number, delay = 0) {
    bursts.push({ x, y, z, kind, age: -delay,
      color: kind === "firework" ? palette[next++ % palette.length]! : kind === "splash" ? 0x47deff : 0xff8214 });
  }

  function draw(dt: number) {
    let count = 0;
    smoke.count = 0;
    for (let b = bursts.length - 1; b >= 0; b--) {
      const p = bursts[b]!;
      const shell = p.kind === "firework";
      const water = p.kind === "splash";
      const life = shell ? 1.36 : 0.72;
      p.age += dt;
      if (p.age >= life) { bursts.splice(b, 1); continue; }
      if (p.age < 0) continue;
      const t = p.age / life;
      if (!shell && !water) {
        smoke.material.opacity = (1 - t) * 0.54;
        for (let i = 0; i < 5; i++) {
          const r = (0.17 + t * 0.49) * (1 + 0.2 * Math.cos(i));
          matrix.makeScale(r, r, r).setPosition(p.x + Math.cos(3 * i) * t, p.y + t * (1 + i / 3), p.z - i * t);
          smoke.setMatrixAt(smoke.count++, matrix);
        }
        if (t > 0.4) continue;
      }
      const rays = shell ? 64 : 28;
      for (let i = 0; i < rays; i++) {
        const angle = i * 2.39996;
        const depth = 2 * (i + 0.5) / rays - 1;
        const spread = Math.sqrt(1 - depth * depth);
        const speed = shell ? 6.4 * spread : water ? 2.8 : 4;
        const dx = Math.cos(angle) * speed;
        const dy = water ? 9 + 11 * spread : Math.sin(angle) * speed;
        const dz = shell ? depth * 4 : water ? Math.sin(angle) * speed : -4;
        for (let j = 0; j < 4 && count < sparks.instanceMatrix.count; j++) {
          const u = t - j * 0.024;
          if (u < 0) break;
          const d = shell ? 1 - (1 - u) ** 3 : u;
          const y = p.y + dy * d - (water ? 21 : 4.2) * u * u;
          if (y < 0) continue;
          const radius = (1 - t) * (1 - j * 0.21) * (shell ? 0.245 : water ? 0.164 : 0.196);
          matrix.makeScale(radius, radius * (water ? 3 : 1.55), radius)
            .setPosition(p.x + d * dx, y, p.z + d * dz);
          sparks.setMatrixAt(count, matrix);
          color.setHex(j === 0 && i % 3 ? 0xfff4c0 : p.color).multiplyScalar(shell ? 2.3 : 1.65);
          sparks.setColorAt(count++, color);
        }
      }
    }
    sparks.count = count;
    sparks.instanceMatrix.needsUpdate = smoke.instanceMatrix.needsUpdate = true;
    if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;
  }

  return { launch, draw, clear() {
    bursts.length = sparks.count = smoke.count = 0;
  } };
}
