import { readAdmiralDraft, type AdmiralDraftReport } from "./admiral-draft.js";
import { focusAdmiralComposer, setAdmiralComposing, setAdmiralError } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

interface ReportReplyProps extends AdmiralDraftReport {
  readonly showTitle?: boolean;
  readonly language: AdmiralLanguage;
  readonly onLinked?: () => void;
}

export function AdmiralReportReplyButton({ seq, delegationId, title, language, showTitle, onLinked }: ReportReplyProps) {
  const t = getAdmiralT(language);
  const link = () => {
    const draft = readAdmiralDraft();
    if (draft.read().sending) return;
    setAdmiralComposing("chat");
    draft.setReport({ seq, delegationId, title });
    setAdmiralError(null);
    onLinked?.();
    focusAdmiralComposer();
  };
  return (
    <button type="button" className="admiral-report-reply" onClick={link} title={title}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 3-4 4 4 4M2 7h7q5 0 5 6" />
      </svg>
      <span>{showTitle ? title + " · " : ""}{t("admiral.reports.reply")}</span>
    </button>
  );
}
