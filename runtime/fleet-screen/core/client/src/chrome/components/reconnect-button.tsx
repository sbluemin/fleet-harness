import { useEffect, useState, type Ref } from "react";

import { useT } from "../../i18n/index.js";
import { reconnectServerNow } from "../../integration/objective-records-sse.js";
import type { ServerStore } from "../../runtime/server-store.js";

// 재연결이 실패하면 EventSource가 거의 즉시 error를 내므로 connection 상태만으로는
// "다시 연결하는 중"이 사람 눈에 걸리지 않는다(실측: 클릭 250ms 뒤 이미 offline).
// 버튼이 눌렸다는 사실은 상태 기계와 무관하게 이 로컬 pending이 보증한다.
const RECONNECT_FEEDBACK_MS = 800;

/** 넘겨받은 머신에만 다시 연결한다. */
export function ReconnectButton({ server, buttonRef }: { readonly server: ServerStore; readonly buttonRef?: Ref<HTMLButtonElement> }) {
  const t = useT();
  const [pending, setPending] = useState<ServerStore | null>(null);
  const waiting = pending === server;

  useEffect(() => {
    if (!waiting) return;
    const handle = setTimeout(() => setPending(null), RECONNECT_FEEDBACK_MS);
    return () => clearTimeout(handle);
  }, [waiting]);

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={waiting}
      onClick={() => {
        setPending(server);
        reconnectServerNow(server);
      }}
    >
      {t(waiting ? "chrome.link.reconnecting" : "chrome.link.reconnect")}
    </button>
  );
}
