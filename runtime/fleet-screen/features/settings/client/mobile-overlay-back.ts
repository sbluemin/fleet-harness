import { useCallback, useEffect, useRef } from "react";

import { pushBackLayer } from "../../../core/client/src/chrome/mobile/mobile-back.js";
import { reportSheetChrome, reportShellChrome } from "../../../core/client/src/chrome/mobile/mobile-chrome.js";
import { pushOverlayHistory, releaseOverlayHistory, runAfterOverlayRelease } from "../../../core/client/src/chrome/mobile/mobile-overlay-history.js";

/**
 * 시트 호스트 밖에서 스스로 서는 폰 겹침(새 기능·함대 연결·새 사령관)의 뒤로. 하드웨어·브라우저 뒤로가 화면을 떠나지 않고 이 겹침을 먼저 닫는다.
 * 돌려주는 함수는 겹침을 닫고 다른 곳으로 갈 때 쓴다 — history 항목이 걷힌 뒤에 옮겨야 새 주소가 걷히는 항목에 쓰이지 않는다.
 * `bottomSheet`면 떠 있는 동안 시스템 바도 시트 면을 따른다.
 */
export function useMobileOverlayBack(active: boolean, onClose: () => void, bottomSheet = true): (action: () => void) => void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const historyRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = pushOverlayHistory(() => { historyRef.current = null; closeRef.current(); });
    historyRef.current = id;
    const releaseLayer = pushBackLayer(() => closeRef.current());
    if (bottomSheet) reportSheetChrome();
    return () => {
      releaseLayer();
      if (historyRef.current === id) { historyRef.current = null; releaseOverlayHistory(id); }
      if (bottomSheet) reportShellChrome();
    };
  }, [active, bottomSheet]);
  return useCallback((action) => {
    const id = historyRef.current;
    historyRef.current = null;
    runAfterOverlayRelease(id, action);
  }, []);
}
