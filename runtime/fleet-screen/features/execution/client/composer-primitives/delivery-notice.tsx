import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useRef } from "react";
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
    const unavailable = /^(commodore|admiral)_(inactive|disabled|stopping)$/.test(code);
    const reason = code === "forbidden" ? "forbidden" : unavailable ? "unavailable"
      : code === "invalid_context_reference" || code === "unknown_operation" ? "reference"
      : code === "attachment_budget_exceeded" ? "budget"
      : code === "unknown_report" ? "report" : code === "plan_text_too_long" ? "shorten" : "checkText";
    const editing = phase === "editing";
    const action = unavailable || code === "forbidden" ? "load" : "edit";
    return <div className="fc-delivery" role="status">
      <span className="fc-delivery-copy">
        <strong>{t(editing ? "composer.delivery.editing" : `composer.delivery.${reason}`)}</strong>
        {editing && <span>{t(`composer.delivery.${reason}`)}</span>}
        {!editing && text && <span>{text.replaceAll("\ufffc", "").trim()}</span>}
        {images && !(editing && editor?.blocked) && <span>{t("composer.delivery.image")}</span>}
        {editor?.blocked && <span>{t("composer.delivery.finishDraft")}</span>}
      </span>
      {!editor ? <button type="button" onClick={openChat}>{t("composer.delivery.chat")}</button>
        : editing ? <button type="button" disabled={editor.blocked} onClick={() => delivery.cancel(editor)}>{t("composer.delivery.cancel")}</button>
        : <>
          <button type="button" onClick={delivery.discardRejected}>{t("composer.delivery.discard")}</button>
          <button type="button" disabled={editor.blocked} onClick={() => void delivery.edit(editor)}>{t(`composer.delivery.${action}`)}</button>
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
