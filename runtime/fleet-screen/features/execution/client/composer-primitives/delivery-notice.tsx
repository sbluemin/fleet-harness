import type { ConsoleLocale } from "@fleet-console/i18n";
import type { MessageDelivery } from "./message-delivery.js";
import { composerT } from "./messages.js";
import "./delivery-notice.css";

export function DeliveryNotice({ delivery, language, openChat, hasDraft }: {
  delivery: MessageDelivery | undefined;
  language: ConsoleLocale | undefined;
  openChat?: (() => void) | undefined;
  hasDraft?: boolean;
}) {
  const view = delivery?.read();
  if (!delivery || !view || view.phase === "sending") return null;
  const t = composerT(language);
  const { phase, text } = view;
  const restoreDraft = !hasDraft && delivery.canReturn;
  return <div className="fc-delivery" role="status">
    <span className="fc-delivery-copy">
      <strong>{t(`composer.delivery.${phase}`)}</strong>
      {phase === "accepted" && hasDraft && <span>{t("composer.delivery.next")}</span>}
      {(phase === "unknown" || phase === "offline") && hasDraft && <span>{t("composer.delivery.unlock")}</span>}
      {phase === "missing" && hasDraft && <span>{t("composer.delivery.hold")}</span>}
      {text && <span>{text.replaceAll("\ufffc", "").trim()}</span>}
    </span>
    {openChat && phase !== "accepted" && <button type="button" onClick={openChat}>{t("composer.delivery.chat")}</button>}
    {phase === "missing" && <button type="button" onClick={() => delivery.putAside(restoreDraft)}>
      {t(restoreDraft ? "composer.delivery.restore" : "composer.delivery.save")}
    </button>}
    {(phase === "missing" || phase === "saved") && <button type="button" onClick={delivery.retry}>{t("composer.delivery.retry")}</button>}
    {(phase === "offline" || phase === "unknown") && <button type="button" disabled={view.checking} onClick={delivery.check}>{t("composer.delivery.check")}</button>}
    {phase !== "checking" && phase !== "missing" && phase !== "saved" && <button type="button" disabled={view.checking} aria-label={t("composer.notice.dismiss")} onClick={delivery.dismiss}>×</button>}
  </div>;
}
