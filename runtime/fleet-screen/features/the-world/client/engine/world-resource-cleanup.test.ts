import { BoxGeometry, Color, DirectionalLight, DynamicDrawUsage, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, PointLight, Raycaster, Scene, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bindConsoleAreaElement } from "@fleet-console/ui/console-area";
import {
  resolveActorPresentation,
  resolveActorPresentationInto,
  type MutableActorPresentation,
} from "../../../character/motion/actor-presentation-policy.js";
import { brookProfile, brookProfileInto } from "./brook-geometry.js";
import { createChoreographyDirector } from "./choreography-director.js";
import { createChristmasDecorations } from "./christmas-decorations.js";
import { createFishingController } from "./fishing-controller.js";
import { createProceduralLanternArch } from "./lantern-arch-prop.js";
import { createLivingWorkflowFx } from "./living-workflow-fx.js";
import { createPlayerAndCameraController } from "./player-controller.js";
import { createSight } from "./scene/scene-sight.js";
import { StaticInstanceView } from "./scene/scene-static-instances.js";
import { createSkyAndLighting } from "./sky-and-lighting.js";
import {
  createTrophyMonumentOrnament,
  disposeSharedTrophyOrnamentGeometries,
} from "./trophy-monument-ornament.js";
import { createVillageAuraController } from "./village-aura-controller.js";
import { resolveVillageAuraState } from "../village-aura-state.js";
import { PLAZA } from "./plaza-layout.js";
import { resolvePlayerCurrentZone } from "../world-projection.js";
import { createWorldNavGrid } from "./world-nav-grid.js";

class FakeCanvas {
  width = 0;
  height = 0;
  constructor(private readonly ctx: unknown) {}
  getContext() {
    return this.ctx;
  }
}

export function stubCanvasDocument(): { readonly createdCanvases: FakeCanvas[] } {
  const createdCanvases: FakeCanvas[] = [];
  const fakeGradient = { addColorStop() {} };
  const fakeCtx = new Proxy(
    {
      createLinearGradient: () => fakeGradient,
      createRadialGradient: () => fakeGradient,
      measureText: () => ({ width: 10 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    },
    {
      get(target, prop: string) {
        if (prop in target) return target[prop as keyof typeof target];
        return () => {};
      },
      set() {
        return true;
      },
    },
  );

  vi.stubGlobal("HTMLCanvasElement", FakeCanvas);
  vi.stubGlobal("document", {
    documentElement: { lang: "ko" },
    createElement(tag: string) {
      if (tag !== "canvas") return {};
      const canvas = new FakeCanvas(fakeCtx);
      createdCanvases.push(canvas);
      return canvas;
    },
  });

  return { createdCanvases };
}

describe("the-world engine resource cleanup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    disposeSharedTrophyOrnamentGeometries();
  });

  it("W1: disposes directional shadow light, point lights, and clears scene.fog on sky-and-lighting dispose", () => {
    stubCanvasDocument();
    const scene = new Scene();
    const rig = createSkyAndLighting(scene);

    expect(scene.fog).not.toBeNull();
    const dirLights: DirectionalLight[] = [];
    const pointLights: PointLight[] = [];
    rig.group.traverse((obj) => {
      if (obj instanceof DirectionalLight) dirLights.push(obj);
      if (obj instanceof PointLight) pointLights.push(obj);
    });
    expect(dirLights).toHaveLength(1);
    expect(pointLights.length).toBeGreaterThanOrEqual(10);

    const dirDisposeSpy = vi.spyOn(dirLights[0]!, "dispose");
    const shadowDisposeSpy = vi.spyOn(dirLights[0]!.shadow, "dispose");
    const pointSpies = pointLights.map((pl) => vi.spyOn(pl, "dispose"));

    rig.dispose();

    expect(dirDisposeSpy).toHaveBeenCalledTimes(1);
    expect(shadowDisposeSpy).toHaveBeenCalledTimes(1);
    for (const spy of pointSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(scene.fog).toBeNull();
  });

  it("W2: ref-counts shared trophy ornament geometries and zeroes backing canvas dimensions on dispose", () => {
    const { createdCanvases } = stubCanvasDocument();
    const ornA = createTrophyMonumentOrnament({
      completedCount: 6,
      prCount: 2,
      evidenceCount: 1,
      toneHex: 0xfbbf24,
    });
    const ornB = createTrophyMonumentOrnament({
      completedCount: 6,
      prCount: 2,
      evidenceCount: 1,
      toneHex: 0xfbbf24,
    });

    const sharedGeos = new Set<{ dispose(): void }>();
    ornA.root.traverse((obj) => {
      if (obj instanceof Mesh) sharedGeos.add(obj.geometry);
    });
    expect(sharedGeos.size).toBeGreaterThanOrEqual(8);
    const geoSpies = [...sharedGeos].map((geo) => vi.spyOn(geo, "dispose"));

    // A 종료 시 B가 살아 있으므로 공유 지오메트리는 dispose되지 않는다.
    ornA.dispose();
    ornA.dispose();
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(0);

    // B 종료 시 마지막 참조가 0이 되며 공유 지오메트리와 캔버스 backing이 모두 정리된다.
    ornB.dispose();
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(createdCanvases.length).toBeGreaterThan(0);
    expect(createdCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);

    // sky-and-lighting + village-aura-controller 캔버스 backing도 dispose 시 0으로 해제된다.
    const startIdx = createdCanvases.length;
    const scene = new Scene();
    const sky = createSkyAndLighting(scene);
    const aura = createVillageAuraController(scene, () => 0);
    const newCanvases = createdCanvases.slice(startIdx);
    expect(newCanvases.length).toBe(7);
    expect(newCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    sky.dispose();
    aura.dispose();
    expect(newCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it("W3: preserves canary BGM unlock timing, clears 650ms interval on unload, and blocks racing resume while suspended", async () => {
    vi.resetModules();
    let nextTimerId = 41;
    const setIntervalSpy = vi.fn(() => {
      nextTimerId += 1;
      return nextTimerId;
    });
    const clearIntervalSpy = vi.fn();
    let createdCtx: {
      state: AudioContextState;
      currentTime: number;
      sampleRate: number;
      destination: object;
      onstatechange: (() => void) | null;
      resume: ReturnType<typeof vi.fn>;
      suspend: ReturnType<typeof vi.fn>;
      createGain: () => { gain: { value: number; setValueAtTime: () => void; linearRampToValueAtTime: () => void; exponentialRampToValueAtTime: () => void; setTargetAtTime: () => void; cancelScheduledValues: () => void }; connect: () => void; disconnect: () => void };
      createOscillator: () => { type: string; frequency: { setValueAtTime: () => void; exponentialRampToValueAtTime: () => void }; connect: () => void; disconnect: () => void; start: () => void; stop: () => void; onended: (() => void) | null };
      createBiquadFilter: () => { type: string; frequency: { setValueAtTime: () => void; value: number }; Q: { value: number }; connect: () => void; disconnect: () => void };
      createBuffer: () => { getChannelData: () => Float32Array };
      createBufferSource: () => { buffer: unknown; loop: boolean; connect: () => void; disconnect: () => void; start: () => void; stop: () => void; onended: (() => void) | null };
    } | null = null;

    class FakeAudioContext {
      state: AudioContextState = "suspended";
      currentTime = 0;
      sampleRate = 48000;
      destination = {};
      onstatechange: (() => void) | null = null;
      resume = vi.fn(async () => {});
      suspend = vi.fn(async () => {
        this.state = "suspended";
      });
      constructor() {
        createdCtx = this;
      }
      createGain() {
        return {
          gain: {
            value: 0,
            setValueAtTime: () => {},
            linearRampToValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
            setTargetAtTime: () => {},
            cancelScheduledValues: () => {},
          },
          connect: () => {},
          disconnect: () => {},
        };
      }
      createOscillator() {
        return {
          type: "sine",
          frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => {},
          onended: null,
        };
      }
      createBiquadFilter() {
        return {
          type: "lowpass",
          frequency: { setValueAtTime: () => {}, value: 0 },
          Q: { value: 1 },
          connect: () => {},
          disconnect: () => {},
        };
      }
      createBuffer() {
        return { getChannelData: () => new Float32Array(128) };
      }
      createBufferSource() {
        return {
          buffer: null,
          loop: false,
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => {},
          onended: null,
        };
      }
    }

    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("window", {
      AudioContext: FakeAudioContext,
      setInterval: setIntervalSpy,
      clearInterval: clearIntervalSpy,
    });

    const audio = await import("./world-audio.js");
    audio.setWorldAudioSuspended(false);
    audio.setBgmEnabled(true);

    // canary 동작 유지: suspended 상태에서도 기존 650ms BGM 인터벌 위상/타이밍 유지
    expect(createdCtx).not.toBeNull();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const intervalHandle = setIntervalSpy.mock.results[0]?.value;

    // 사용자 제스처로 running이 되어도 인터벌이 중복 생성되지 않는다.
    createdCtx!.state = "running";
    createdCtx!.onstatechange?.();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // 완전 언로드/일시정지(setWorldAudioSuspended(true)) 시 stopBgmInternal로 650ms 인터벌이 확실히 해제되고,
    // AudioContext suspend + 지연된 racing resume이 running으로 튀어도 즉시 재일시정지하며 인터벌을 재시작하지 않는다.
    audio.setWorldAudioSuspended(true);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledWith(intervalHandle);
    expect(createdCtx!.suspend).toHaveBeenCalledTimes(1);

    createdCtx!.state = "running";
    createdCtx!.onstatechange?.();
    expect(createdCtx!.suspend).toHaveBeenCalledTimes(2);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // suspended 상태(autoplay 차단 중)에서 바로 언로드되어도 650ms 인터벌이 남지 않는다.
    audio.setWorldAudioSuspended(false);
    createdCtx!.state = "suspended";
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    const secondHandle = setIntervalSpy.mock.results[1]?.value;
    audio.setWorldAudioSuspended(true);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
    expect(clearIntervalSpy).toHaveBeenLastCalledWith(secondHandle);
    expect(createdCtx!.suspend).toHaveBeenCalledTimes(3);

    audio.setBgmEnabled(false);
    audio.setWorldAudioSuspended(false);
  });

  it("W4: pre-allocates DynamicDrawUsage instanceColor buffers before compileAsync for living-workflow-fx and village-aura-controller", () => {
    stubCanvasDocument();
    const scene = new Scene();
    const fx = createLivingWorkflowFx(scene, () => 0);
    const fxMeshesWithColor: InstancedMesh[] = [];
    scene.traverse((obj) => {
      if (obj instanceof InstancedMesh && obj.instanceColor !== null) {
        fxMeshesWithColor.push(obj);
      }
    });
    expect(fxMeshesWithColor).toHaveLength(19);
    for (const mesh of fxMeshesWithColor) {
      expect(mesh.instanceColor?.usage).toBe(DynamicDrawUsage);
    }
    fx.dispose();

    const auraScene = new Scene();
    const aura = createVillageAuraController(auraScene, () => 0);
    const auraMeshes: InstancedMesh[] = [];
    auraScene.traverse((obj) => {
      if (obj instanceof InstancedMesh) auraMeshes.push(obj);
    });
    expect(auraMeshes).toHaveLength(3);
    for (const mesh of auraMeshes) {
      expect(mesh.instanceColor).not.toBeNull();
      expect(mesh.instanceColor?.usage).toBe(DynamicDrawUsage);
    }
    aura.dispose();
  });

  it("W5: prunes localSpeeches by active actors without an arbitrary 64 cap and preserves them across suspend", async () => {
    const store = await import("../world-store.js");
    store.unloadTheWorld();
    store.enterTheWorld({ reducedMotion: true });
    for (let i = 0; i < 80; i += 1) {
      store.pushActorSpeech(`actor-${i}`, `msg-${i}`);
    }
    // 64개 초과 액터가 모두 살아 있으면 임의 절삭 없이 전부 유지
    expect(Object.keys(store.getWorldStoreSnapshot().localSpeeches)).toHaveLength(80);
    expect(store.getWorldStoreSnapshot().localSpeeches["actor-0"]?.text).toBe("msg-0");
    expect(store.getWorldStoreSnapshot().localSpeeches["actor-79"]?.text).toBe("msg-79");

    // 현재 존재하는 액터 집합에 없는 키만 정리
    const activeActors = Array.from({ length: 70 }, (_, idx) => ({ id: `actor-${idx + 10}` }));
    store.pruneLocalSpeeches(activeActors);
    expect(Object.keys(store.getWorldStoreSnapshot().localSpeeches)).toHaveLength(70);
    expect(store.getWorldStoreSnapshot().localSpeeches["actor-9"]).toBeUndefined();
    expect(store.getWorldStoreSnapshot().localSpeeches["actor-10"]?.text).toBe("msg-10");

    // 절전(suspended) 및 빠른 재진입 시 말풍선 상태 유지
    store.suspendTheWorld();
    expect(Object.keys(store.getWorldStoreSnapshot().localSpeeches)).toHaveLength(70);
    store.enterTheWorld({ reducedMotion: true });
    expect(Object.keys(store.getWorldStoreSnapshot().localSpeeches)).toHaveLength(70);

    // 완전 언로드(closed) 시 비움
    store.unloadTheWorld();
    expect(Object.keys(store.getWorldStoreSnapshot().localSpeeches)).toHaveLength(0);
  });

  it("W6: reflects console-area width changes on the same frame in district focus and caches stationary drawer occlusion raycasts", () => {
    vi.stubGlobal("window", {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      matchMedia: undefined,
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    let areaWidth = 1280;
    const fakeArea = {
      isConnected: true,
      ownerDocument: null,
      style: {
        getPropertyValue: () => "",
        setProperty: () => {},
        removeProperty: () => "",
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: areaWidth, height: 720 }),
    } as unknown as HTMLElement;
    const unbindArea = bindConsoleAreaElement(fakeArea);

    const ctrl = createPlayerAndCameraController();
    const camera = new PerspectiveCamera(46, 16 / 9, 0.4, 1480);
    const getGroundHeight = () => 0;
    const resolveMovement = (_cx: number, _cz: number, nx: number, nz: number) => ({ x: nx, z: nz });

    // 1. 창 크기 변경 없이 .console-area 폭만 바뀌어도(작업대 분할 등) 같은 프레임에 카메라 프레이밍에 즉시 반영된다.
    ctrl.focusDistrict(10, 10, 4, getGroundHeight);
    const runDistrictFrame = () => {
      ctrl.update({
        dt: 0.016,
        lifecycle: "open",
        cameraMode: "follow",
        reducedMotion: true,
        inputLocked: false,
        focusActorPos: null,
        focusFraming: "none",
        camera,
        getGroundHeight,
        resolveMovement,
        onDustParticle: () => {},
      });
    };
    runDistrictFrame();
    const wideCamX = camera.position.x;
    const wideCamZ = camera.position.z;
    // window resize / ResizeObserver 없이 폭만 820(< 900)으로 변경 → 같은 프레임에 즉시 측면 오프셋 제거
    areaWidth = 820;
    runDistrictFrame();
    expect(Math.hypot(camera.position.x - wideCamX, camera.position.z - wideCamZ)).toBeGreaterThan(0.1);

    // 2. 드로어 프레이밍 정지 상태에서 메시 차폐 레이캐스트가 안정화 후 0회로 캐시된다.
    ctrl.clearDistrictFocus();
    const boxGeo = new BoxGeometry(3, 4, 3);
    const boxMat = new MeshBasicMaterial();
    const occMesh = new Mesh(boxGeo, boxMat);
    occMesh.position.set(3, 2, 3);
    occMesh.updateMatrixWorld(true);
    ctrl.setCameraOccluders([occMesh]);

    const intersectSpy = vi.spyOn(Raycaster.prototype, "intersectObjects");
    const runDrawerFrame = () => {
      ctrl.update({
        dt: 0.016,
        lifecycle: "open",
        cameraMode: "follow",
        reducedMotion: true,
        inputLocked: true,
        focusActorPos: { x: 2, z: 2 },
        focusFraming: "drawer",
        camera,
        getGroundHeight,
        resolveMovement,
        onDustParticle: () => {},
      });
    };
    // 초기 프레임 안정화
    runDrawerFrame();
    runDrawerFrame();
    runDrawerFrame();
    intersectSpy.mockClear();
    // 정지 프레임 5회 동안 추가 3D 메시 레이캐스트 0회
    for (let i = 0; i < 5; i += 1) {
      runDrawerFrame();
    }
    expect(intersectSpy).not.toHaveBeenCalled();

    boxGeo.dispose();
    boxMat.dispose();
    ctrl.dispose();
    unbindArea();
  });

  it("W7: brookProfileInto matches brookProfile bit-for-bit without allocating", () => {
    const out = { centerZ: 0, halfWidth: 0 };
    for (let x = -170; x <= 170; x += 17) {
      const expected = brookProfile(x);
      const res = brookProfileInto(x, out);
      expect(res).toBe(out);
      expect(res.centerZ).toBe(expected.centerZ);
      expect(res.halfWidth).toBe(expected.halfWidth);
    }
  });

  it("W8: shares theme materials in lantern-arch-prop and plaque canvases/materials in trophy-monument-ornament with ref-counted disposal", () => {
    const { createdCanvases } = stubCanvasDocument();

    // 1. lantern-arch-prop: 동일 테마 아치 2기는 groundGlowMat 외 6개 머티리얼을 공유하고, 마지막 해제 시 모두 dispose한다.
    const archA = createProceduralLanternArch({ theme: "sakura", phaseSeed: 1 });
    const archB = createProceduralLanternArch({ theme: "sakura", phaseSeed: 2 });
    const collectMats = (root: { traverse(cb: (o: unknown) => void): void }) => {
      const mats = new Set<{ dispose(): void }>();
      root.traverse((o) => {
        if (o instanceof Mesh && o.material && !Array.isArray(o.material)) {
          mats.add(o.material);
        }
      });
      return mats;
    };
    const matsA = collectMats(archA.root);
    const matsB = collectMats(archB.root);
    const sharedArchMats = [...matsA].filter((m) => matsB.has(m));
    const uniqueArchMats = [...matsA].filter((m) => !matsB.has(m));
    expect(sharedArchMats).toHaveLength(6);
    expect(uniqueArchMats).toHaveLength(1); // groundGlowMat (phaseSeed별 독립)

    const sharedArchSpies = sharedArchMats.map((m) => vi.spyOn(m, "dispose"));
    const uniqueArchSpy = vi.spyOn(uniqueArchMats[0]!, "dispose");
    archA.dispose();
    expect(uniqueArchSpy).toHaveBeenCalledTimes(1);
    for (const spy of sharedArchSpies) expect(spy).toHaveBeenCalledTimes(0);
    archB.dispose();
    for (const spy of sharedArchSpies) expect(spy).toHaveBeenCalledTimes(1);

    // 2. trophy-monument-ornament: 동일 등급·성과·톤 기념비 2기는 512×288 명판 캔버스 2장과 7개 머티리얼을 100% 공유한다.
    const canvasBefore = createdCanvases.length;
    const trA = createTrophyMonumentOrnament({ completedCount: 6, prCount: 2, evidenceCount: 1, toneHex: 0xfbbf24 });
    const trB = createTrophyMonumentOrnament({ completedCount: 9, prCount: 4, evidenceCount: 1, toneHex: 0xfbbf24 });
    expect(createdCanvases.length - canvasBefore).toBe(2); // 4장이 아닌 2장만 생성
    const trMatsA = collectMats(trA.root);
    const trMatsB = collectMats(trB.root);
    expect([...trMatsA].every((m) => trMatsB.has(m))).toBe(true);
    const trMatSpies = [...trMatsA].map((m) => vi.spyOn(m, "dispose"));

    trA.dispose();
    for (const spy of trMatSpies) expect(spy).toHaveBeenCalledTimes(0);
    expect(createdCanvases.slice(canvasBefore).every((c) => c.width > 0 && c.height > 0)).toBe(true);

    trB.dispose();
    for (const spy of trMatSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(createdCanvases.slice(canvasBefore).every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it("W9: dirty-gates huddle slot probing in choreography-director, preserves presentation equivalence, and snaps perimeter cells in nav-grid", () => {
    // 1. resolveActorPresentationInto와 resolveActorPresentation 결과 완전 일치
    const out: MutableActorPresentation = {
      worldAnim: "idle",
      expression: "normal",
      blush: 0,
      animPhase: 0,
      working: false,
      attentionBeckon: false,
    };
    const samples = [
      { state: "running" as const, activity: "edit" as const, workStep: "edit", needsAttention: false, focused: false, moving: false },
      { state: "idle" as const, activity: null, workStep: null, needsAttention: true, focused: false, moving: false, inAttentionRange: true },
      { state: "idle" as const, activity: null, workStep: null, needsAttention: false, focused: true, conversing: true, moving: false },
      { state: "idle" as const, activity: null, workStep: null, needsAttention: false, focused: false, moving: false, emoteKind: "cheer" as const, emoteRemainingSec: 1.0, emoteElapsedSec: 0.4 },
    ];
    for (const s of samples) {
      const expected = resolveActorPresentation(s);
      const actual = resolveActorPresentationInto(s, out);
      expect(actual).toBe(out);
      expect(actual).toEqual(expected);
    }

    // 2. world-nav-grid snapToOpen & findPath 동작 검증
    const nav = createWorldNavGrid();
    nav.bake([{ x: 4, z: 4, r: 3.2 }], () => false, () => false, 40);
    const snapped = nav.snapToOpen(4, 4, true);
    expect(Math.hypot(snapped.x - 4, snapped.z - 4)).toBeGreaterThan(3.0);
    const path = nav.findPath(0, 4, 8, 4);
    expect(path.length).toBeGreaterThan(0);

    // 3. choreography-director 허들 슬롯 계산은 첫 프레임 1회만 수행되고, 입력 불변 프레임에서는 isWalkable을 재호출하지 않는다.
    const scene = new Scene();
    const director = createChoreographyDirector(scene);
    director.setNavGrid(nav);
    const makeCrew = (id: string, x: number) => ({
      id,
      baseId: 1,
      name: id,
      subtitle: "",
      summaryLines: [],
      role: "member" as const,
      shape: "egg" as const,
      tone: "amber" as const,
      quaker: null,
      state: "running" as const,
      activity: "edit" as const,
      needsAttention: false,
      zoneId: "outpost:obj-1",
      objectiveId: "obj-1",
      rootObjectiveId: "obj-1",
      homeX: x,
      homeZ: 12,
      hat: null,
    });
    director.syncActors([makeCrew("m1", 10), makeCrew("m2", 12)]);

    const isWalkableSpy = vi.fn(() => true);
    const resolveMovement = (_cx: number, _cz: number, nx: number, nz: number) => ({ x: nx, z: nz });
    const playerPos = new Vector3(0, 0, 0);

    director.update(0.016, 0.016, 0, playerPos, null, isWalkableSpy, resolveMovement);
    const firstFrameCalls = isWalkableSpy.mock.calls.length;
    expect(firstFrameCalls).toBeGreaterThan(0);

    isWalkableSpy.mockClear();
    for (let i = 0; i < 5; i += 1) {
      director.update(0.016, 0.032 + i * 0.016, 0, playerPos, null, isWalkableSpy, resolveMovement);
    }
    expect(isWalkableSpy).not.toHaveBeenCalled();

    director.dispose();
  });

  it("W10: reuses zone/perfStats references, preserves aura state priority, and skips culled district ground queries", () => {
    stubCanvasDocument();
    // 1. resolvePlayerCurrentZone 불변 참조 재사용(0-GC)
    const regionLabels = {
      forest: "숲",
      harbor: "항구",
      canyon: "협곡",
      alpine: "고산",
      maple: "단풍 천문대",
      sunflower: "해바라기 농장",
      wetland: "반딧불 습지",
      springs: "온천 버섯숲",
    };
    const z1 = resolvePlayerCurrentZone(PLAZA.warp.x, PLAZA.warp.z, [], "광장", "초원", regionLabels);
    const z2 = resolvePlayerCurrentZone(PLAZA.warp.x + 0.5, PLAZA.warp.z + 0.5, [], "광장", "초원", regionLabels);
    expect(z1.kind).toBe("plaza");
    expect(z2).toBe(z1);
    const z3 = resolvePlayerCurrentZone(80, 80, [], "광장", "초원", regionLabels);
    expect(z3).not.toBe(z1);
    expect(z3.kind).toBe("meadow");

    // 2. village-aura-controller: getPerfStats 재사용 + 구역 cap(3) 및 tier=0 지면 쿼리 생략
    const scene = new Scene();
    const groundHeightSpy = vi.fn(() => 0.4);
    const aura = createVillageAuraController(scene, groundHeightSpy);
    const makeDistrict = (idx: number, tier: 0 | 1 | 2 | 3 | 4 | 5) => ({
      id: `d-${idx}`,
      theaterId: `t-${idx}`,
      label: `District ${idx}`,
      villageId: "v1",
      commodoreId: "c1",
      commodoreName: "Cmd 1",
      status: "available" as const,
      tone: "amber" as const,
      x: 20 + idx * 2,
      z: 20,
      radius: 2,
      rotationY: 0,
      fileCount: 8,
      dirCount: 2,
      totalEntries: 10,
      truncated: false,
      metricsLoaded: true,
      tier,
      tierCode: "hamlet" as const,
      progress01: 0.5,
      remainingToNext: 5,
      nextTierThreshold: 20,
      linkedObjectiveIds: [],
      activeWorkStep: null,
      needsAttention: false,
      hasError: false,
    });
    const village = {
      id: "v1",
      commodoreId: "c1",
      label: "Village 1",
      tone: "amber" as const,
      biome: "meadow" as const,
      x: 20,
      z: 20,
      radius: 8,
      gateAngle: 0,
      overallTier: 2 as const,
      overallTierCode: "hamlet" as const,
      maxDistrictTier: 2 as const,
      totalFiles: 40,
      totalDirs: 10,
      totalEntries: 50,
      activeObjectiveCount: 1,
      completedObjectiveCount: 0,
      openAsksCount: 0,
      needsAttention: false,
      hasError: false,
      workStep: "edit",
      routineCount: 0,
      districts: [
        makeDistrict(0, 0), // tier 0 -> skip getGroundHeight
        makeDistrict(1, 2),
        makeDistrict(2, 2),
        makeDistrict(3, 2), // index 3 >= maxDistricts(3) -> skip
        makeDistrict(4, 2), // index 4 >= maxDistricts(3) -> skip
      ],
    };
    expect(resolveVillageAuraState(village, [])).toBe("working");

    aura.update(0.016, 1.0, 0.9, null, [village], []);
    // 가로등 2개 + tier>=1 구역 2개(d-1, d-2)만 쿼리 = 최대 4회 (d-0, d-3, d-4 생략)
    expect(groundHeightSpy.mock.calls.length).toBeLessThanOrEqual(4);

    const stats1 = aura.getPerfStats();
    aura.update(0.016, 1.016, 0.9, null, [village], []);
    const stats2 = aura.getPerfStats();
    expect(stats2).toBe(stats1);
    aura.dispose();
  });

  it("W11: living-workflow-fx caches sky-ring heights and static arc matrices, and shares duplicate FX/fishing resources", () => {
    const scene = new Scene();
    const groundHeightSpy = vi.fn(() => 0.5);
    const fx = createLivingWorkflowFx(scene, groundHeightSpy);

    const instanced: InstancedMesh[] = [];
    scene.traverse((obj) => {
      if (obj instanceof InstancedMesh) instanced.push(obj);
    });

    // 공유 smallOctaGeo(skyRingRuneInst + workSparkInst) 및 fwParticleMat(fwRocketInst + fwSparkInst) 확인
    const geoCounts = new Map<unknown, number>();
    const matCounts = new Map<unknown, number>();
    for (const mesh of instanced) {
      geoCounts.set(mesh.geometry, (geoCounts.get(mesh.geometry) ?? 0) + 1);
      matCounts.set(mesh.material, (matCounts.get(mesh.material) ?? 0) + 1);
    }
    expect(Array.from(geoCounts.values()).some((c) => c >= 2)).toBe(true);
    expect(Array.from(matCounts.values()).some((c) => c >= 2)).toBe(true);

    // 1. skyRings 고도 캐시: 동일 villages 참조에서는 첫 프레임 이후 getGroundHeight 재호출 없음
    const villages = [
      {
        id: "v1",
        commodoreId: "c1",
        label: "Village 1",
        tone: "amber" as const,
        biome: "meadow" as const,
        x: 22,
        z: 18,
        radius: 8,
        gateAngle: 0,
        overallTier: 2 as const,
        overallTierCode: "hamlet" as const,
        maxDistrictTier: 2 as const,
        totalFiles: 10,
        totalDirs: 2,
        totalEntries: 12,
        activeObjectiveCount: 0,
        completedObjectiveCount: 0,
        openAsksCount: 0,
        needsAttention: false,
        hasError: false,
        workStep: null,
        routineCount: 0,
        districts: [],
      },
    ];
    fx.setSkyRingsVisible(true);
    fx.update(0.016, 1.0, villages, []);
    const callsAfterFirst = groundHeightSpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    fx.update(0.016, 1.016, villages, []);
    expect(groundHeightSpy.mock.calls.length).toBe(callsAfterFirst);

    // 새 villages 배열 전달 시 재계산
    fx.update(0.016, 1.032, [...villages], []);
    expect(groundHeightSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    fx.setSkyRingsVisible(false);

    // 2. 공유 아크 정적 베지에 세그먼트 행렬 dirty-gating:
    //    fade-in 완료 후 nightFactor/snowFactor가 같으면 instanceMatrix.version이 증가하지 않음
    fx.setSharedTheaterArcs([{ fromX: -12, fromZ: -8, toX: 14, toZ: 10, colorHex: 0x60a5fa }]);
    fx.update(0.016, 2.0, villages, [], { nightFactor: 0.2, snowFactor: 0, flightAltitude: 0, reducedMotion: true });
    const activeArcMeshes = instanced.filter((m) => Boolean(m.geometry.getAttribute("aSegFade")) && m.visible && m.count > 0);
    expect(activeArcMeshes.length).toBe(1);
    const [sharedArcMesh] = activeArcMeshes;
    const sharedVer1 = sharedArcMesh!.instanceMatrix.version;

    // 다음 프레임(동일 nightFactor/snowFactor): 행렬 재업로드 없음
    fx.update(0.016, 2.016, villages, [], { nightFactor: 0.2, snowFactor: 0, flightAltitude: 0, reducedMotion: true });
    expect(sharedArcMesh!.instanceMatrix.version).toBe(sharedVer1);

    // nightFactor 변경 시 폭 보정에 따라 행렬 재업로드
    fx.update(0.016, 2.032, villages, [], { nightFactor: 0.8, snowFactor: 0, flightAltitude: 0, reducedMotion: true });
    expect(sharedArcMesh!.instanceMatrix.version).toBeGreaterThan(sharedVer1);

    fx.dispose();

    // 3. fishing-controller: 낚싯대 끝고리 + 찌 핀이 단일 yellowAccentMat 공유 및 1회 dispose
    const fishScene = new Scene();
    const fishing = createFishingController(fishScene);
    const yellowMats = new Set<MeshBasicMaterial>();
    let yellowMeshCount = 0;
    fishScene.traverse((obj) => {
      if (obj instanceof Mesh && obj.material instanceof MeshBasicMaterial && obj.material.color.getHex() === 0xfde047) {
        yellowMats.add(obj.material);
        yellowMeshCount += 1;
      }
    });
    expect(yellowMeshCount).toBe(8);
    expect(yellowMats.size).toBe(1);
    const [sharedYellowMat] = Array.from(yellowMats);
    const yellowDisposeSpy = vi.spyOn(sharedYellowMat!, "dispose");
    fishing.dispose();
    expect(yellowDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("W13: gates Christmas decorations to snow weather, stays within 20 instanced buckets, avoids the brook, and disposes owned GPU resources", () => {
    const scene = new Scene();
    const decor = createChristmasDecorations(scene, () => 0.5);
    const villages = [
      {
        id: "village-alpha",
        commodoreId: "comm-alpha",
        label: "Alpha",
        tone: "crimson" as const,
        biome: "meadow" as const,
        x: -24,
        z: -24,
        radius: 8.5,
        gateAngle: 0.78,
        overallTier: 3 as const,
        overallTierCode: "hamlet" as const,
        maxDistrictTier: 3 as const,
        totalFiles: 120,
        totalDirs: 18,
        totalEntries: 138,
        routineCount: 0,
        completedObjectiveCount: 1,
        activeObjectiveCount: 0,
        openAsksCount: 0,
        needsAttention: false,
        hasError: false,
        workStep: null,
        districts: [
          {
            id: "dist-1",
            villageId: "village-alpha",
            commodoreId: "comm-alpha",
            commodoreName: "Alpha",
            theaterId: "th-1",
            label: "Core",
            status: "available" as const,
            x: -26.5,
            z: -26.5,
            radius: 2.6,
            rotationY: 0.6,
            tone: "crimson" as const,
            fileCount: 120,
            dirCount: 18,
            totalEntries: 138,
            truncated: false,
            metricsLoaded: true,
            tier: 3 as const,
            tierCode: "hamlet" as const,
            progress01: 0.5,
            remainingToNext: 100,
            nextTierThreshold: 250,
            linkedObjectiveIds: [],
            activeWorkStep: null,
            needsAttention: false,
            hasError: false,
          },
        ],
      },
    ];
    // Include one pole inside the brook channel (x=0, z=brookProfile(0).centerZ) to confirm exclusion
    const brookCenterZ = brookProfile(0).centerZ;
    decor.syncLayout(villages, [
      { x: 0, z: brookCenterZ, yaw: 0 },
      { x: -16, z: -16, yaw: 0.4 },
    ]);

    expect(decor.group.visible).toBe(false);
    decor.setWeather("snow");
    expect(decor.group.visible).toBe(true);
    decor.update(1.5, 0.9);
    const stats = decor.getStats();
    expect(stats.visible).toBe(true);
    expect(stats.bucketCount).toBeGreaterThan(0);
    expect(stats.bucketCount).toBeLessThanOrEqual(20);
    expect(stats.treeCount).toBeGreaterThanOrEqual(6);
    expect(stats.snowmanCount).toBeGreaterThanOrEqual(5);
    expect(stats.wreathCount).toBeGreaterThanOrEqual(5);
    expect(stats.giftCount).toBeGreaterThanOrEqual(20);
    expect(stats.bulbCount).toBeGreaterThanOrEqual(80);

    const instanced: InstancedMesh[] = [];
    const mats = new Set<MeshBasicMaterial | import("three").Material>();
    decor.group.traverse((obj) => {
      if (obj instanceof InstancedMesh) {
        instanced.push(obj);
        if (!Array.isArray(obj.material)) mats.add(obj.material);
      }
    });
    expect(instanced.length).toBe(stats.bucketCount);

    // Conservative frustum culling trims off-screen non-shadow instances, keeps shadow casters, and restores on camera/weather changes
    const shadowCount = () => instanced.filter((m) => m.castShadow).reduce((acc, m) => acc + m.count, 0);
    const totalCount = () => instanced.reduce((acc, m) => acc + m.count, 0);
    const shadowBefore = shadowCount();
    const cam = new PerspectiveCamera(45, 1280 / 800, 0.5, 220);
    const viewProj = new Matrix4();
    const syncView = (pos: [number, number, number], target: [number, number, number]) => {
      cam.position.set(...pos);
      cam.lookAt(...target);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      decor.syncFrustum(viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    };

    syncView([12, 8, 12], [35, 1, 35]);
    const culledSubmitted = totalCount();
    expect(culledSubmitted).toBeLessThan(stats.totalInstances);
    expect(shadowCount()).toBe(shadowBefore);

    decor.setWeather("clear");
    expect(decor.group.visible).toBe(false);
    decor.setWeather("snow");
    syncView([16, 45, 36], [-12, 0, -12]);
    expect(totalCount()).toBeGreaterThan(culledSubmitted);

    decor.setWeather("clear");
    expect(decor.group.visible).toBe(false);

    const instSpies = instanced.map((m) => vi.spyOn(m, "dispose"));
    const matSpies = Array.from(mats).map((m) => vi.spyOn(m, "dispose"));

    decor.dispose();
    expect(scene.children).not.toContain(decor.group);
    for (const spy of instSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it("retains pending matrix and color uploads when a hidden batch shrinks and grows before drawing", () => {
    const source = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 15);
    for (let i = 0; i < source.count; i++) {
      source.setMatrixAt(i, new Matrix4().makeTranslation(i, 0, 0));
      source.setColorAt(i, new Color(i / source.count, 0, 0));
    }
    const batch = new StaticInstanceView(source);
    const sight = createSight();
    sight.view.setFromProjectionMatrix(new Matrix4());
    const spheres = new Float32Array(source.count * 4);
    const select = (visible: (index: number) => boolean) => {
      for (let i = 0; i < source.count; i++) spheres[i * 4] = visible(i) ? 0 : 2;
      batch.select(sight, spheres);
      return batch.count;
    };

    // No draw between selections. The last five slots are reused without another copy.
    expect(select(i => i >= 5)).toBe(10);
    expect(select(i => i < 5)).toBe(5);
    expect(select(i => i < 5 || i >= 10)).toBe(10);
    expect(batch.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 10 * 16 }]);
    expect(batch.instanceColor!.updateRanges).toEqual([{ start: 0, count: 10 * 3 }]);
    batch.dispose();
    source.dispose();
    source.geometry.dispose();
    source.material.dispose();
  });

  it("gates cold entry until nearby buildings and first frame finish, and resumes suspended entry directly into reveal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const store = await import("../world-store.js");
    try {
      store.unloadTheWorld();

      // 1. Cold entry: once real preparation reports start, the blind 1120ms timer must not prematurely open.
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(false);

      store.reportWorldEntryProgress({ stage: "loading_module", progress: 0.1 });
      store.reportWorldEntryProgress({ stage: "building_scene", progress: 0.35, completedCount: 6, totalCount: 18 });
      store.reportWorldEntryProgress({ stage: "compiling_shaders", progress: 0.62 });
      // Progress must stay monotonic even if a stale lower number arrives.
      store.reportWorldEntryProgress({ stage: "loading_buildings", progress: 0.4, completedCount: 4, totalCount: 12 });
      expect(store.getWorldStoreSnapshot().entryStage).toBe("loading_buildings");
      expect(store.getWorldStoreSnapshot().entryProgress).toBeCloseTo(0.62, 4);
      expect(store.getWorldStoreSnapshot().entryCompletedCount).toBe(4);
      expect(store.getWorldStoreSnapshot().entryTotalCount).toBe(12);

      vi.advanceTimersByTime(2_500);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(store.getWorldStoreSnapshot().entryStage).toBe("loading_buildings");

      // Single reveal opens once after ready signal.
      store.beginWorldEntryReveal({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(store.getWorldStoreSnapshot().entryStage).toBe("revealing");
      expect(store.getWorldStoreSnapshot().entryProgress).toBe(1);

      vi.advanceTimersByTime(600);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");
      expect(store.getWorldStoreSnapshot().entryStage).toBe("ready");

      // 2. Immediate return from suspended skips preparation stages and enters revealing directly.
      store.suspendTheWorld();
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(true);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("revealing");

      vi.advanceTimersByTime(360);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(false);

      // 3. Wake from sleep (closed) resets entry progress and gates cold preparation again.
      store.unloadTheWorld();
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("closed");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(false);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("loading_module");
      expect(store.getWorldStoreSnapshot().entryProgress).toBeLessThan(0.1);
      store.reportWorldEntryProgress({ stage: "loading_buildings", progress: 0.85, completedCount: 10, totalCount: 12 });
      vi.advanceTimersByTime(2_000);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");

      // 4. Suspending mid-load before boot completes must resume sky-first cold loading (never resumeDive->open),
      //    never bring the world forward while suspended (even after 15s), survive repeated suspends on one generation,
      //    and reveal cleanly once the first frame arrives.
      const genBeforeMidSuspend = store.getWorldStoreSnapshot().entryGeneration;
      store.suspendTheWorld();
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");
      store.reportWorldEntryProgress({ stage: "loading_buildings", progress: 0.91, completedCount: 11, totalCount: 12 });
      vi.advanceTimersByTime(16_000);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");

      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(false);
      expect(store.getWorldStoreSnapshot().entryGeneration).toBe(genBeforeMidSuspend);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("loading_buildings");
      expect(store.getWorldStoreSnapshot().entryProgress).toBeCloseTo(0.91, 4);

      // Second suspend mid-load still preserves single generation and resumes cold loading.
      store.suspendTheWorld();
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(false);
      expect(store.getWorldStoreSnapshot().entryGeneration).toBe(genBeforeMidSuspend);
      vi.advanceTimersByTime(1_000);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("diving");

      store.beginWorldEntryReveal({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().entryStage).toBe("revealing");
      vi.advanceTimersByTime(600);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");
      expect(store.getWorldStoreSnapshot().entryStage).toBe("ready");

      // After boot finishes, suspending and returning uses short resumeDive again.
      store.suspendTheWorld();
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(true);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("revealing");
      vi.advanceTimersByTime(360);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");

      // Background ready or WebGL error while suspended must not bring the world forward, and clears pending cold boot.
      store.unloadTheWorld();
      store.enterTheWorld({ reducedMotion: false });
      store.reportWorldEntryProgress({ stage: "compiling_shaders", progress: 0.55 });
      store.suspendTheWorld();
      store.beginWorldEntryReveal({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(true);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("revealing");
      vi.advanceTimersByTime(360);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");

      store.unloadTheWorld();
      store.enterTheWorld({ reducedMotion: false });
      store.reportWorldEntryProgress({ stage: "compiling_shaders", progress: 0.55 });
      store.suspendTheWorld();
      store.cancelWorldEntryVeil();
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("suspended");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().resumeDive).toBe(true);
      vi.advanceTimersByTime(360);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("open");

      // 5. Canceling cold entry during loading ignores a late ready signal during the 180ms fade,
      //    and re-entering mid-fade starts a clean fresh cold entry.
      store.unloadTheWorld();
      store.enterTheWorld({ reducedMotion: false });
      store.reportWorldEntryProgress({ stage: "loading_buildings", progress: 0.85, completedCount: 10, totalCount: 12 });
      const genBeforeCancel = store.getWorldStoreSnapshot().entryGeneration;
      store.cancelColdWorldEntry({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().entryCanceling).toBe(true);
      store.beginWorldEntryReveal({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().entryStage).not.toBe("revealing");
      store.enterTheWorld({ reducedMotion: false });
      expect(store.getWorldStoreSnapshot().entryCanceling).toBe(false);
      expect(store.getWorldStoreSnapshot().entryGeneration).toBe(genBeforeCancel + 1);
      expect(store.getWorldStoreSnapshot().entryStage).toBe("loading_module");

      // Cancel completes cleanly after 180ms without entering escaping.
      store.cancelColdWorldEntry({ reducedMotion: false });
      vi.advanceTimersByTime(180);
      expect(store.getWorldStoreSnapshot().lifecycle).toBe("closed");
      expect(store.getWorldStoreSnapshot().entryCanceling).toBe(false);

      store.unloadTheWorld();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
