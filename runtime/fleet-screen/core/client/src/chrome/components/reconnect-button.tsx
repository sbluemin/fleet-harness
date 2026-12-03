import { useEffect, useState, type Ref } from "react";

import { useT } from "../../i18n/index.js";
import { reconnectObjectiveRecordsSseNow } from "../../integration/objective-records-sse.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";

// 재연결이 실패하면 EventSource가 거의 즉시 error를 내므로 connection 상태만으로는
// "다시 연결하는 중"이 사람 눈에 걸리지 않는다(실측: 클릭 250ms 뒤 이미 offline).
// 버튼이 눌렸다는 사실은 상태 기계와 무관하게 이 로컬 pending이 보증한다.
const RECONNECT_FEEDBACK_MS = 800;

interface ReconnectButtonProps {
  readonly buttonRef?: Ref<HTMLButtonElement>;
}

export function ReconnectButton({ buttonRef }: ReconnectButtonProps = {}) {
  const t = useT();
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const [trackedKey, setTrackedKey] = useState(activeServerKey);
  const [pending, setPending] = useState(false);
  if (trackedKey !== activeServerKey) {
    setTrackedKey(activeServerKey);
    if (pending) setPending(false);
  }
  const effectivePending = trackedKey === activeServerKey && pending;

  useEffect(() => {
    if (!effectivePending) return;
    const handle = setTimeout(() => setPending(false), RECONNECT_FEEDBACK_MS);
    return () => clearTimeout(handle);
  }, [effectivePending, activeServerKey]);

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={effectivePending}
      onClick={() => {
        setPending(true);
        reconnectObjectiveRecordsSseNow();
      }}
    >
      {t(effectivePending ? "chrome.link.reconnecting" : "chrome.link.reconnect")}
    </button>
  );
}
