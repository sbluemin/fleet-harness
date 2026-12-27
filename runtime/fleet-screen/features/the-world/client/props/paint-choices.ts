import { Box3, Mesh, OrthographicCamera, Scene, Vector3, WebGLRenderer } from "three";
import { releaseModel, retainModel } from "./attachments.js";
import type { WorldProp } from "./contract.js";
import { getWorldPropModelUrl } from "./index.js";
import { propMaterial } from "./prop-finish.js";

// Keep the shared shader linked between thumbnails, even when their materials are disposed.
let preview: { brush: WebGLRenderer; material: ReturnType<typeof propMaterial>; ready: Promise<void> } | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
let viewers = 0;

function releaseWhenUnused() {
  if (viewers || !preview) return;
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    preview?.material.dispose();
    preview?.brush.dispose();
    preview?.brush.forceContextLoss();
    preview = undefined;
  }, 2000);
}

// Recreating a WebGL context on the first scroll costs more than rendering the visible rows.
export function holdWorkshopPreview(signal: AbortSignal) {
  if (signal.aborted) return;
  clearTimeout(expiry);
  viewers++;
  signal.addEventListener("abort", () => {
    viewers--;
    releaseWhenUnused();
  }, { once: true });
}

// Returning to a recent accessory should not start a renderer just for its three controls.
const palettes = new Map<string, HTMLCanvasElement[]>();
export function paintPropThumbnail(prop: WorldProp, color: number, canvas: HTMLCanvasElement, signal: AbortSignal) {
  return paintChoices(prop, [canvas], signal, color);
}

export async function paintChoices(
  prop: WorldProp, targets: NodeListOf<HTMLCanvasElement> | HTMLCanvasElement[], signal: AbortSignal, selected?: number,
) {
  const url = getWorldPropModelUrl(prop.id);
  if (!url || signal.aborted || !targets[0]) return;
  const { width, height } = targets[0];
  if (!width || !height) return;
  const key = [prop.id, width, height, targets.length].join(":");
  const cached = selected === undefined && palettes.get(key);
  if (cached) {
    targets.forEach((canvas, i) => {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, width, height);
      ctx?.drawImage(cached[i]!, 0, 0);
    });
    return;
  }
  try {
    const template = await retainModel(url);
    if (signal.aborted) return;
    const model = template.clone();
    const scene = new Scene();
    scene.add(model);
    const bounds = new Box3().setFromObject(model);
    const size = bounds.getSize(new Vector3());
    model.position.sub(bounds.getCenter(new Vector3()));
    const aspect = width / height;
    const radius = Math.max(size.x / aspect, size.y, size.z) * .62;
    const camera = new OrthographicCamera(-radius * aspect, radius * aspect, radius, -radius, .01, 10);
    camera.position.set(-.6, prop.slot === "trail" ? 6 : 1.6, 4);
    camera.lookAt(0, 0, 0);
    if (!preview) {
      const brush = new WebGLRenderer({ alpha: true, antialias: true });
      const material = propMaterial(prop, { level: 2, color: selected ?? 0 });
      model.traverse(part => { if (part instanceof Mesh) part.material = material; });
      const ready = brush.compileAsync(scene, camera).then(() => {}, () => {});
      preview = { brush, material, ready };
    }
    const { brush, ready } = preview;
    clearTimeout(expiry);
    await ready;
    releaseWhenUnused();
    if (signal.aborted) return;
    if (brush.domElement.width !== width || brush.domElement.height !== height) {
      brush.setSize(width, height, false);
    }
    targets.forEach((target, color) => {
      const material = propMaterial(prop, { level: 2, color: selected ?? color });
      try {
        model.traverse(part => { if (part instanceof Mesh) part.material = material; });
        brush.render(scene, camera);
        const ctx = target.getContext("2d");
        ctx?.clearRect(0, 0, width, height);
        ctx?.drawImage(brush.domElement, 0, 0);
      } finally {
        material.dispose();
      }
    });
    if (selected === undefined) {
      const copies = Array.from(targets, target => {
        const copy = document.createElement("canvas");
        copy.width = width;
        copy.height = height;
        copy.getContext("2d")?.drawImage(target, 0, 0);
        return copy;
      });
      if (palettes.size >= 6) palettes.delete(palettes.keys().next().value!);
      palettes.set(key, copies);
    }
  } finally {
    releaseModel(url);
  }
}
