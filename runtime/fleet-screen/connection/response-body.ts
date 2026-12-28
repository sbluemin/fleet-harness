/**
 * 쓰지 않는 응답의 본문을 끝까지 흘려보낸다. 읽지 않고 두면 브라우저가 그 요청을 끝내지 못하고
 * 화면을 닫을 때까지 응답과 연결 자원을 붙잡는다. 취소하면 중계가 서버 연결까지 끊으므로 읽어서 비운다.
 */
export function drainResponse(response: Response): void {
  if (!response.body || response.bodyUsed) return;
  void response.arrayBuffer().catch(() => undefined);
}

/**
 * 실패 응답은 상태만 보고 본문을 버리는 호출이 많다. 원본을 비우고 읽을 수 있는 사본을 돌려준다.
 * 성공 응답은 크거나 끝나지 않는 스트림일 수 있어 건드리지 않는다. 본문을 쓰지 않는 호출이 직접 비운다.
 */
export function releaseFailedResponse(response: Response): Response {
  if (response.ok || !response.body || response.bodyUsed) return response;
  const readable = response.clone();
  drainResponse(response);
  return readable;
}
