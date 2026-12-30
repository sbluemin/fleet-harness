import { useEffect, useState, type Ref } from "react";

import { useT } from "../../i18n/index.js";
import { reconnectServerNow } from "../../integration/objective-records-sse.js";
import { useOptionalScreenSlots } from "../../runtime/screen-context.js";
import type { ServerStore } from "../../runtime/server-store.js";

// 재연결이 실패하면 EventSource가 거의 즉시 error를 내므로 connection 상태만으로는
// "다시 연결하는 중"이 사람 눈에 걸리지 않는다(실측: 클릭 250ms 뒤 이미 offline).
// 버튼이 눌렸다는 사실은 상태 기계와 무관하게 이 로컬 pending이 보증한다.
const RECONNECT_FEEDBACK_MS = 800;

/** 넘겨받은 머신에만 다시 연결한다. SSH 머신이면 앱이 쥔 SSH부터 지금 다시 잇고, 그 시도가 끝날 때까지 기다린다. */
export function ReconnectButton({ server, buttonRef }: { readonly server: ServerStore; readonly buttonRef?: Ref<HTMLButtonElement> }) {
  const t = useT();
  const [pending, setPending] = useState<ServerStore | null>(null);
  const [dialing, setDialing] = useState<ServerStore | null>(null);
  const managed = useOptionalScreenSlots()?.shell.managed;
  const waiting = pending === server || dialing === server;

  useEffect(() => {
    if (pending === null) return;
    const handle = setTimeout(() => setPending(null), RECONNECT_FEEDBACK_MS);
    return () => clearTimeout(handle);
  }, [pending]);

  const reconnect = (): void => {
    setPending(server);
    if (server.connection.accessPath !== "ssh" || !managed?.reconnect || !managed.targets.get().includes(server.id)) {
      reconnectServerNow(server);
      return;
    }
    setDialing(server);
    void managed.reconnect(server.id).catch(() => undefined).then(() => {
      setDialing((current) => (current === server ? null : current));
      // SSH가 이어지면 앱이 연결을 깨운다. 이미 살아난 실시간 연결을 다시 끊지 않는다.
      if (server.connection.status.get() !== "open") reconnectServerNow(server);
    });
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={waiting}
      onClick={reconnect}
    >
      {t(waiting ? "chrome.link.reconnecting" : "chrome.link.reconnect")}
    </button>
  );
}
