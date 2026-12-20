import { useOpenFleetChromeSettings } from "./fleet-chrome-recovery.js";
import { getT as getBrowserT } from "./i18n.js";

/** 대화 기록 속 가운데 줄 — 도구가 플릿 크롬 끊김으로 거절된 자리에 한 번 누르면 설정 → 브라우저로 가는 단추를 단다. */
export function FleetChromeRecoveryNote({ language }: { readonly language: "en" | "ko" | undefined }) {
  const t = getBrowserT(language);
  const open = useOpenFleetChromeSettings();
  return (
    <div className="group-chat-line group-chat-note is-warn fc-chrome-recovery-note" role="status">
      <span className="group-chat-note-text">{t("terminal.browser.chrome.recovery.disconnected")}</span>
      <button
        type="button"
        className="fc-chrome-recovery-link"
        aria-label={t("terminal.browser.chrome.recovery.openAria")}
        onClick={open}
      >
        {t("terminal.browser.chrome.recovery.open")}
      </button>
    </div>
  );
}

/** 흐름(Flow) 경고 카드 끝의 같은 바로가기 — 카드 문구는 카드가 말하고, 여기서는 단추 하나만 선다. */
export function FleetChromeRecoveryAction({ language }: { readonly language: "en" | "ko" | undefined }) {
  const t = getBrowserT(language);
  const open = useOpenFleetChromeSettings();
  return (
    <button
      type="button"
      className="fc-chrome-recovery-link"
      aria-label={t("terminal.browser.chrome.recovery.openAria")}
      onClick={open}
    >
      {t("terminal.browser.chrome.recovery.open")}
    </button>
  );
}
