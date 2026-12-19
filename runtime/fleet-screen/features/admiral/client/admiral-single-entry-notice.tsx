import { openAdmiralConversation } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

export interface AdmiralSingleEntryNoticeProps {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly language: AdmiralLanguage;
}

/**
 * Admiral 실험 기능 켜짐 시 개별 사령관 화면 하단 입력 캡슐을 대체하는 단일 창구 안내 바.
 * 사령관의 상태·대화·목표는 투명하게 조회하되, 새 요청과 지시는 Admiral 창구로 일원화한다.
 */
export function AdmiralSingleEntryNotice({
  commodoreId,
  commodoreName,
  language,
}: AdmiralSingleEntryNoticeProps) {
  const t = getAdmiralT(language);
  const quoteLabel = t("admiral.singleEntry.quotePrefix", { name: commodoreName });

  return (
    <div
      className="admiral-single-entry-notice"
      role="status"
      data-testid="admiral-single-entry-notice"
    >
      <p className="admiral-single-entry-copy">{t("admiral.singleEntry.notice")}</p>
      <div className="admiral-single-entry-actions">
        <button
          type="button"
          className="admiral-single-entry-btn is-primary"
          data-testid="admiral-return-button"
          onClick={() => openAdmiralConversation()}
        >
          {t("admiral.singleEntry.return")}
        </button>
        <button
          type="button"
          className="admiral-single-entry-btn"
          data-testid="admiral-compose-for-commodore"
          onClick={() => openAdmiralConversation({
            label: quoteLabel,
            commodoreId,
            commodoreAlias: commodoreName,
          })}
        >
          {t("admiral.singleEntry.compose")}
        </button>
      </div>
    </div>
  );
}
