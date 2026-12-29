import { FileLoader } from "three";
import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { unpackGlb } from "../../../../shared/packed-glb.js";

/**
 * 월드의 GLB는 모두 이 함수로 읽는다. 브라우저 빌드가 GLB를 다시 압축하므로 `GLTFLoader`로 바로 읽으면 열리지 않는다.
 * 호스트가 전송 중 이미 풀어 준 경우도 있어 URL 대신 실제 바이트로 구분한다.
 * 재질·노드의 수명은 호출한 장면이 관리하므로 파싱 결과를 장면 간에 공유하지 않는다.
 */
export async function loadNavalModel(url: URL | string): Promise<GLTF> {
  const source = url.toString();
  const loader = new FileLoader();
  loader.setResponseType("arraybuffer");
  const bytes = await loader.loadAsync(source) as ArrayBuffer;
  // 작은 자산은 번들러가 data URL로 바꿀 수 있다.
  return parseModel(bytes, source.startsWith("data:") ? "" : source.slice(0, source.lastIndexOf("/") + 1));
}

/** 이미 받아 둔 GLB를 읽는다. */
export async function parseModel(bytes: ArrayBuffer, path: string): Promise<GLTF> {
  const header = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  const compressed = header[0] === 0x1f && header[1] === 0x8b;
  const data = compressed
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    : bytes;
  return new GLTFLoader().parseAsync(unpackGlb(data), path);
}
