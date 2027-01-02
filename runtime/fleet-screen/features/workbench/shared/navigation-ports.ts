import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

export interface ClientConsoleEventsCapability {
  /**
   * 콘솔 공용 스트림에서 이 채널의 프레임을 함대의 모든 머신에서 받는다. 받는 쪽은 함께 온 서버의 상태에만 쓴다. 서버 쪽 `registerSseChannel`의 짝이며,
   * 올린 채널만 브라우저까지 온다. 받는 쪽이 없으면 프레임은 조용히 버려진다.
   */
  subscribe(channel: string, onEvent: (payload: unknown, server: ServerStore) => void): () => void;
  /**
   * 스트림이 끊겼다 다시 열릴 때마다 울린다. 첫 연결에서는 울리지 않는다.
   *
   * 서버는 단절 중에 보낸 프레임을 다시 보내지 않으므로, 사건으로만 갱신하던 기능 데이터는 이 신호에서 스스로
   * 다시 읽어야 한다. 오류 없이 멈춘 연결도 호스트가 감지해 다시 열므로 이 신호에 포함된다. 코어 목록(Objective·그룹·
   * Theater)은 이 신호 전에 이미 다시 읽혀 있다. 구버전 호스트에는 없을 수 있다(apiVersion 은 같다) — 없으면 재연결을
   * 알 길이 없는 것으로 다룬다.
   */
  onReconnect?(listener: (server: ServerStore) => void): () => void;
}


export interface ClientRailCapability {
  /** rail 패널을 펼친다. 공유 링크로 들어온 플러그인이 자기 패널을 세울 때 쓴다. */
  open(panelId: string, params?: Readonly<Record<string, string>>): void;
  /** 지정한 패널이 현재 활성 상태일 때만 닫는다. */
  close(panelId: string): void;
}
