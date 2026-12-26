import { readAdmiralDraft, type AdmiralDraftReport } from "./admiral-draft.js";
import { focusAdmiralComposer, setAdmiralComposing, setAdmiralError } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

interface ReportReplyProps extends AdmiralDraftReport {
  readonly showTitle?: boolean;
  readonly language: AdmiralLanguage;
  readonly onLinked?: () => void;
}

/** 보고를 입력창에 연결하고 채팅의 그 보고로 간다. 보내는 중이면 연결하지 않는다. */
export function linkAdmiralReport(report: AdmiralDraftReport, onLinked?: () => void): void {
  const draft = readAdmiralDraft();
  if (draft.read().sending) return;
  setAdmiralComposing("chat");
  draft.setReport(report);
  setAdmiralError(null);
  onLinked?.();
  focusAdmiralComposer();
}

export function AdmiralReportReplyButton({ seq, delegationId, title, language, showTitle, onLinked }: ReportReplyProps) {
  const t = getAdmiralT(language);
  const link = () => linkAdmiralReport({ seq, delegationId, title }, onLinked);
  return (
    <button type="button" className="admiral-report-reply" onClick={link} title={title}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 3-4 4 4 4M2 7h7q5 0 5 6" />
      </svg>
      <span>{showTitle ? title + " · " : ""}{t("admiral.reports.reply")}</span>
    </button>
  );
}
