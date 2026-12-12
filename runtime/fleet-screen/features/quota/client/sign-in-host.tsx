import { useEffect, useId, useRef, useState } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useStoreSnapshot } from "@fleet-console/ui/store";

import { getT } from "./i18n/index.js";
import { QuotaPanel } from "./quota-panel.js";
import { getQuotaApi, subscribeQuotaApi } from "./summary-store.js";
import { QUOTA_PANEL_OPEN_EVENT } from "./toolbar-summary.js";

/**
 * 대화 컴포저(사용량 단추)가 없는 화면에서 로그인 패널을 연다.
 * 단추가 보이면 `requestQuotaPanelOpen`이 모델 › 공급자 연결로 이동하고 이 이벤트는 보내지 않는다.
 */
export function QuotaSignInHost(): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  const api = useStoreSnapshot(subscribeQuotaApi, getQuotaApi);
  const popupLayer = usePopupLayer();
  const layerId = usePopupLayerId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const screenDoc = popupLayer?.screenDocument ?? (typeof document !== "undefined" ? document : null);
  const locale: ConsoleLocale = screenDoc?.documentElement.lang === "ko" ? "ko" : "en";
  const t = getT(locale, false);

  useEffect(() => {
    const win = screenDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!win) return undefined;
    const onOpen = () => setOpen(true);
    win.addEventListener(QUOTA_PANEL_OPEN_EVENT, onOpen);
    return () => win.removeEventListener(QUOTA_PANEL_OPEN_EVENT, onOpen);
  }, [screenDoc]);

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: () => setOpen(false),
  });

  // canary와 같이 열 때 닫기(✕) 단추로 자동 포커스를 옮기지 않고, Tab 가두기와 닫힘 복원만 유지한다.
  usePopupFocus({
    open,
    layerId,
    containerRef: dialogRef,
    autoFocus: false,
    trapTab: true,
    restoreFocus: true,
  });

  return (
    <PopupPortal open={open} layerId={layerId} mode="modal" blocking>
      <div className="quota-signin-scrim">
        <div ref={dialogRef} className="quota-signin-dialog" role="dialog" aria-modal="true" aria-labelledby={labelId} tabIndex={-1}>
          <div className="quota-signin-bar">
            <button type="button" className="quota-signin-close" aria-label={t("quota.signin.close")} onClick={() => setOpen(false)}>✕</button>
          </div>
          {api
            ? <QuotaPanel api={api} locale={locale} labelId={labelId} />
            : <p className="quota-signin-note" id={labelId}>{t("quota.signin.unavailable")}</p>}
        </div>
      </div>
    </PopupPortal>
  );
}
