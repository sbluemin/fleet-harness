import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * 압축한 해군기지 GLB와 일반 GLB를 같은 방식으로 읽는다.
 * 호스트가 전송 중 이미 풀어 준 경우도 있어 URL 대신 실제 바이트로 구분한다.
 * 재질·노드의 수명은 호출한 장면이 관리하므로 파싱 결과를 장면 간에 공유하지 않는다.
 */
export async function loadNavalModel(url: URL | string): Promise<GLTF> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Naval model request failed (${response.status}): ${url}`);

  const bytes = await response.arrayBuffer();
  const header = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  const compressed = header[0] === 0x1f && header[1] === 0x8b;
  const data = compressed
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    : bytes;
  // 작은 자산은 번들러가 data URL로 바꿀 수 있다.
  const path = /^https?:/u.test(response.url) ? new URL(".", response.url).href : "";
  return new GLTFLoader().parseAsync(data, path);
}
