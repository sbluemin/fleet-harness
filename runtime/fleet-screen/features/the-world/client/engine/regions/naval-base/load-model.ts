import type { Group } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/** Self-contained GLBs. A host serving Content-Encoding: gzip has already
 * had its response decoded by fetch, regardless of the asset suffix. */
export async function loadNavalModel(url: string | URL, signal?: AbortSignal): Promise<Group> {
  const response = await fetch(url, { signal: signal ?? null });
  if (!response.ok) throw new Error(`Naval model: HTTP ${response.status}`);
  let bytes = await response.arrayBuffer();
  const magic = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await new Response(stream).arrayBuffer();
  }
  signal?.throwIfAborted();
  const { scene } = await new GLTFLoader().parseAsync(bytes, "");
  return scene;
}
