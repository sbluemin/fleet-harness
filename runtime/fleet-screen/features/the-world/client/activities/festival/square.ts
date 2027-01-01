import { AdditiveBlending, Group, InstancedMesh, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, ShaderMaterial } from "three";
import { createTreeMaterial, mountTreeBatch } from "../../engine/meadow-tree-models.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";
import type { Festival } from "./calendar.js";

type Kind = Festival["id"];
const garlands = { lantern: "Chorong", blossoms: "Sakura", sparkler: "Bulbs", moon: "Stars", parcel: "Baubles" } as const;
const treeSites = [
  [-4.8, -0.9], [4.8, -0.9], [-9, -6], [9, -6], [-5.7, -11], [5.7, -11], [-11, -17], [11, -17],
] as const;

/** 한 종류의 장식은 광장의 세 거리에서 같은 지오메트리를 쓴다. */
function buildSquare(source: Group, parcel: Object3D) {
  const root = new Group();
  const layers = { lantern: new Group(), blossoms: new Group(), sparkler: new Group(), moon: new Group(), parcel: new Group() };
  root.add(...Object.values(layers));
  const glowing = new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  const transform = new Object3D();
  function batch(parent: Group, name: string, count: number, illuminated = false) {
    const template = source.getObjectByName(name) as Mesh;
    const mesh = new InstancedMesh(template.geometry, illuminated ? glowing : template.material, count);
    parent.add(mesh);
    return mesh;
  }
  function put(mesh: InstancedMesh, i: number, x: number, y: number, z: number, scale = 1, yaw = 0) {
    transform.position.set(x, y, z);
    transform.scale.setScalar(scale);
    transform.rotation.set(0, yaw, 0);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
  }
  const poles = batch(root, "Pole", 12);
  for (const id of Object.keys(layers) as Kind[]) {
    const lines = batch(layers[id], garlands[id], 9, id !== "blossoms");
    for (let row = 0; row < 3; row++) {
      const z = -4.5 - row * 8;
      for (let col = 0; col < 3; col++) put(lines, row * 3 + col, (col - 1) * 8.1, 4.91, z);
      if (id === "lantern") {
        for (let col = 0; col < 4; col++) put(poles, row * 4 + col, (col - 1.5) * 8.1, 0, z);
      }
    }
  }
  // 광장 가로수와 같은 벚나무 모델과 잎 재질을 쓴다.
  const breeze = { value: 0 };
  const dusk = { value: 0 };
  mountTreeBatch(layers.blossoms, "blossom", 5.6, treeSites.map(([x, z], i) => ({
    x, y: 0, z, scale: 0.94 + (i % 3) * 0.1, rotationY: i * 2.4, toneSeed: (i * 0.37) % 1,
  })), createTreeMaterial({ uTime: breeze, uNight: dusk, uSnow: { value: 0 } }));
  const pine = batch(layers.parcel, "Pine", treeSites.length);
  treeSites.forEach(([x, z], i) => {
    put(pine, i, x, 0, z, 1.4 + (i % 3) * 0.16);
  });
  const fullMoon = batch(layers.moon, "Harvest", 1, true);
  const moon = { x: 22, y: 11.6, z: -1.1, radius: 2.46 };
  put(fullMoon, 0, moon.x, moon.y, moon.z, moon.radius, -Math.PI / 2);
  // 달 표면의 분화구가 광륜에 비치지 않도록 별도의 빛 효과만 겹친다.
  const halo = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: `varying vec2 disk;
      void main() {
        disk = uv * 2. - 1.;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `varying vec2 disk;
      void main() {
        float r = length(disk);
        float glow = smoothstep(.41, .47, r) * pow(max(0., 1. - r), 2.) * .85;
        gl_FragColor = vec4(1., .86, .48, glow);
      }`,
  }));
  halo.position.set(moon.x, moon.y, moon.z);
  halo.rotation.y = -Math.PI / 2;
  halo.scale.setScalar(moon.radius * 2.15);
  layers.moon.add(halo);
  const stand = batch(layers.moon, "Stand", 1);
  put(stand, 0, 0, 0, 3.2, 1.4, -Math.PI / 2);
  const cakes = ["Dough", "Sesame", "Cake"].map(name => {
    const cake = batch(layers.moon, name, 1);
    put(cake, 0, 0, 0.91, 3.2, 1.68, -Math.PI / 2);
    return cake;
  });
  const gifts = Array.from({ length: 3 }, () => {
    const gift = parcel.clone();
    gift.scale.setScalar(1.5);
    layers.parcel.add(gift);
    return gift;
  });
  const wishes = batch(layers.lantern, "Wish", 45, true);
  const petals = batch(layers.blossoms, "Petal", 145);
  wishes.frustumCulled = petals.frustumCulled = false;

  function animate(mesh: InstancedMesh, time: number) {
    const rising = mesh === wishes;
    for (let i = 0; i < mesh.count; i++) {
      const phase = i * 2.399;
      const p = (i * 0.618 + time * (0.041 + (i % 5) * 0.005)) % 1;
      const x = (i * 4.7 % 24) - 12 + Math.sin(time + phase) * 0.7;
      const z = 3 - (i * 7.3 % 23);
      put(mesh, i, x, rising ? 2.1 + 13 * p : 10 * (1 - p), z,
        rising ? 0.77 + (i % 5) * 0.14 : 0.09 + (i % 7) * 0.016, time + phase);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  let step = 0;
  let changed = 0;
  return {
    root,
    dress(id: Kind | undefined) {
      root.visible = !!id;
      for (const key of Object.keys(layers) as Kind[]) layers[key].visible = key === id;
    },
    progress(next: number, elapsed: number) {
      changed = elapsed;
      step = next;
    },
    update(id: Kind, elapsed: number, reduced: boolean, night: number) {
      breeze.value = reduced ? 0 : elapsed;
      dusk.value = night;
      if (id === "lantern" || id === "blossoms") animate(id === "lantern" ? wishes : petals, reduced ? 0 : elapsed);
      if (id === "moon") cakes.forEach((cake, i) => { cake.visible = i + 1 === step; });
      if (id === "parcel") gifts.forEach((gift, i) => {
        gift.visible = i < step;
        if (!gift.visible) return;
        const progress = reduced || i + 1 < step ? 1 : Math.min(1, (elapsed - changed) / 0.75);
        gift.position.set([3.56, -3.48, 2.7][i]! * progress, 0.41 + Math.sin(progress * Math.PI) * 1.7, 1.5 - progress * 1.3);
      });
    },
  };
}

/** 축제가 열리거나 연습을 처음 시작할 때만 광장 꾸러미를 읽는다. */
export function squareDecorations(parent: Group) {
  let square: ReturnType<typeof buildSquare> | undefined;
  let loading = false;
  let closed = false;
  let current: Kind | undefined;
  let step = 0;
  let time = 0;
  return {
    dress(id: Kind | undefined, parcel: Object3D | undefined) {
      current = id;
      square?.dress(id);
      if (!id || !parcel || loading || square) return;
      loading = true;
      void loadNavalModel(worldAsset("activities/festival/square.glb.gz")).then(({ scene }) => {
        if (closed) return disposeObjectTree(scene);
        scene.visible = false;
        square = buildSquare(scene, parcel);
        parent.add(scene, square.root);
        square.dress(current);
        square.progress(step, time);
      }).catch(() => { loading = false; });
    },
    progress(next: number) { step = next; square?.progress(next, time); },
    update(elapsed: number, reduced: boolean, night: number) {
      time = elapsed;
      if (current) square?.update(current, elapsed, reduced, night);
    },
    dispose() { closed = true; },
  };
}
