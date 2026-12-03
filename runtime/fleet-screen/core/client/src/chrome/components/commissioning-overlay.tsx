import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { useLayoutEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import { useGlobalSettingsStore } from "../../../../../features/settings/client/global-settings-store.js";
import { takeCommissioningReturnFocus } from "../../integration/shortcuts.js";
import { useT } from "../../i18n/index.js";
import { closeOnboarding } from "../../integration/store.js";
import type { ConsoleState } from "../../integration/types.js";

interface CommissioningOverlayProps {
  readonly state: ConsoleState;
}

export function CommissioningOverlay({ state }: CommissioningOverlayProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const location = useLocation();
  const navigate = useNavigate();
  const globalSettings = useGlobalSettingsStore();
  const hasCommodores = useCommodoreList().length > 0;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const skipReturnFocusRef = useRef(false);
  const primaryActionRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);

  // pending 동안만 숨긴다 — 첫 부팅의 자동 열림은 설정이 결정되기 전에 번쩍이면 안 된다. 설정 조회가
  // 실패한 뒤에도 사용자가 팔레트·시작 블록에서 명시적으로 열면 가이드는 서야 한다. 그렇지 않으면
  // onboardingOpen만 켜진 채 아무것도 보이지 않고, 다음 시도는 이미 열린 것으로 보아 무시된다.
  const visible = globalSettings.loadStatus !== "pending" && state.onboardingOpen;

  // `usePopupFocus`보다 먼저 실행해 초점이 카드 안으로 옮겨지기 전의 opener를 포착한다.
  useLayoutEffect(() => {
    if (!visible) return;
    skipReturnFocusRef.current = false;
    // 팔레트처럼 자신이 닫히며 여는 표면은 opener를 채널로 넘긴다 — 그 경우 activeElement는 이미 body다.
    returnFocusRef.current = takeCommissioningReturnFocus()
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    return () => {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (skipReturnFocusRef.current) {
        skipReturnFocusRef.current = false;
        return;
      }
      target?.focus?.();
    };
  }, [visible]);

  usePopupDismiss({
    open: visible,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: closeOnboarding,
  });

  usePopupFocus({
    open: visible,
    layerId,
    containerRef: cardRef,
    initialFocusRef: primaryActionRef,
    trapTab: true,
    restoreFocus: false,
  });

  if (!visible) return null;

  const handleCreateCommodore = () => {
    // 생성 모달로 포커스를 넘기므로 닫힘 cleanup이 예전 요소로 포커스를 되돌리지 않게 한다.
    skipReturnFocusRef.current = true;
    closeOnboarding();
    if (location.pathname !== "/objectives") navigate("/objectives");
    requestCommodoreCreate();
  };

  const onObjectivesRoute = location.pathname === "/objectives";

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="commissioning-overlay" role="dialog" aria-modal="true" aria-labelledby="commissioning-title">
        <div className="commissioning-scrim" role="presentation" aria-hidden="true" />
        <section className="commissioning-card" ref={cardRef}>
          <header className="commissioning-header">
            <FleetMark />
            <span className="commissioning-eyebrow">{t("chrome.commissioning.eyebrow")}</span>
            <h2 id="commissioning-title">{t(hasCommodores ? "chrome.commissioning.readyTitle" : "sidebar.starter.title")}</h2>
            <p>{t(hasCommodores ? "chrome.commissioning.readyBody" : "sidebar.starter.body")}</p>
          </header>

          <ol className="commissioning-steps">
            <li className="commissioning-step is-current">
              <span className="commissioning-step-node" aria-hidden="true">1</span>
              <div className="commissioning-step-body">
                <h3>{t(hasCommodores ? "chrome.commissioning.step2Title" : "chrome.commissioning.createTitle")}</h3>
                <p>{t(hasCommodores ? "chrome.commissioning.step2Body" : "chrome.commissioning.createBody")}</p>
                {!hasCommodores ? (
                  <button
                    type="button"
                    ref={(node) => {
                      primaryActionRef.current = node;
                    }}
                    className="commissioning-primary-action"
                    onClick={handleCreateCommodore}
                  >
                    {t("chrome.commissioning.createArrow")}
                  </button>
                ) : onObjectivesRoute ? (
                  <button
                    type="button"
                    ref={(node) => {
                      primaryActionRef.current = node;
                    }}
                    className="commissioning-primary-action"
                    onClick={closeOnboarding}
                  >
                    {t("chrome.commissioning.startHereArrow")}
                  </button>
                ) : (
                  <Link
                    ref={(node) => {
                      primaryActionRef.current = node;
                    }}
                    className="commissioning-primary-action"
                    to="/objectives"
                    onClick={closeOnboarding}
                  >
                    {t("chrome.commissioning.goToObjectiveRecordsArrow")}
                  </Link>
                )}
              </div>
            </li>
          </ol>

          <footer className="commissioning-footer">
            <button type="button" className="commissioning-skip" onClick={closeOnboarding}>{t("chrome.commissioning.skip")}</button>
          </footer>
        </section>
      </div>
    </PopupPortal>
  );
}

/** 첫 실행 카드 머리의 작은 표식 — 캔버스 위에 떠 있는 두 패널. 테마 토큰만 쓴다. */
function FleetMark() {
  return (
    <svg className="commissioning-mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <rect className="commissioning-mark-plate" x="1" y="1" width="38" height="38" rx="11" />
      <rect className="commissioning-mark-panel" x="10" y="12" width="12" height="16" rx="3" />
      <rect className="commissioning-mark-fill" x="24" y="12" width="6" height="7" rx="2" />
      <rect className="commissioning-mark-panel" x="24" y="21" width="6" height="7" rx="2" opacity="0.7" />
    </svg>
  );
}
