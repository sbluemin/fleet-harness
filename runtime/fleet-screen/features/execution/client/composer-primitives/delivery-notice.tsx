import type { ConsoleLocale } from "@fleet-console/i18n";
import { useOptionalScreenSlots } from "../../../../core/client/src/runtime/screen-context.js";
import { useOpenFleetChromeSettings } from "../../../browser/client/fleet-chrome-recovery.js";
import { useEffect, useRef, useState } from "react";
import type { DeliveryEditor, MessageDelivery } from "./message-delivery.js";
import { composerT } from "./messages.js";
import "./delivery-notice.css";

export function DeliveryNotice({ delivery, language, openChat, hasDraft, editor }: {
  delivery: MessageDelivery | undefined;
  language: ConsoleLocale | undefined;
  openChat?: (() => void) | undefined;
  hasDraft?: boolean;
  editor?: DeliveryEditor;
}) {
  const view = delivery?.read();
  const slots = useOptionalScreenSlots();
  const openChromeSettings = useOpenFleetChromeSettings();
  const [armed, setArmed] = useState<typeof view>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  const quotes = editor?.quotes;
  useEffect(() => {
    if (quotes && view?.phase === "editing") return delivery?.bindQuotes(quotes);
  }, [delivery, view, quotes]);
  const seen = useRef<typeof view>(null);
  useEffect(() => {
    if (!view?.autoEdit || !delivery || !editor || seen.current === view) return;
    seen.current = view;
    if (!hasDraft && !editor.blocked) void delivery.edit(editor, true);
  }, [delivery, view, editor, hasDraft]);
  if (!delivery || !view || view.phase === "sending") return null;
  const t = composerT(language);
  const { phase, text } = view;
  if (view.rejection) {
    const { code, images } = view.rejection;
    const chrome = code === "chrome_disconnected";
    const expired = code === "attachment_not_found";
    const unavailable = /^(commodore|admiral)_(inactive|disabled|stopping|unavailable|deleting)$/.test(code) || code === "unknown_commodore";
    const reason = code === "forbidden" ? "forbidden" : unavailable ? "unavailable"
      : code === "invalid_context_reference" || code === "unknown_operation" ? "reference"
      : code === "attachment_budget_exceeded" ? "budget"
      : code === "unknown_report" ? "report" : code === "plan_text_too_long" ? "shorten" : "checkText";
    const editing = phase === "editing";
    const action = unavailable || chrome || code === "forbidden" ? "load" : "edit";
    const hasImages = !!editor?.attachments?.read().items.length;
    const blocked = editor?.blocked || (!editing && (hasImages || !!quotes?.read().length));
    const chromeSettings = chrome && !!slots?.pages && !!slots.shell.managed;
    const message = chrome ? t(chromeSettings ? "composer.deck.chromeDisconnected" : "composer.delivery.chromeDesktop")
      : expired ? t("composer.attach.expired") : t(`composer.delivery.${reason}`);
    return <div className="fc-delivery" role="status">
      <span className="fc-delivery-copy">
        <strong>{editing ? t("composer.delivery.editing") : message}</strong>
        {editing && !(expired && hasImages) && <span>{message}</span>}
        {chromeSettings && <button type="button" onClick={openChromeSettings}>{t("composer.deck.chromeSettings")}</button>}
        {!editing && text && <span>{text.replaceAll("\ufffc", "").trim()}</span>}
        {images && !expired && !(editing && hasImages) && <span>{t("composer.delivery.image")}</span>}
        {blocked && <span>{t("composer.delivery.finishDraft")}</span>}
      </span>
      {!editor ? <button type="button" onClick={openChat}>{t("composer.delivery.chat")}</button>
        : editing ? <button type="button" disabled={editor.blocked} onClick={() => delivery.cancel(editor)}>{t("composer.delivery.cancel")}</button>
        : <>
          <button type="button" onClick={() => armed === view ? delivery.discardRejected() : setArmed(view)}>
            {t(armed === view ? "composer.delivery.confirmDiscard" : "composer.delivery.discard")}
          </button>
          <button type="button" disabled={blocked} onClick={() => void delivery.edit(editor)}>{t(`composer.delivery.${action}`)}</button>
        </>}
    </div>;
  }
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
