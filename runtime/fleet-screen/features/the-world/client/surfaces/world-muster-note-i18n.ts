import type { ConsoleLocale } from "@fleet-console/i18n";

type MusterNoteMessageMap = Readonly<Record<string, string>>;

const KO_MESSAGES = {
  entryBtn: "오늘의 한마디",
  entryAria: "오늘의 한마디 작성 열기",
  title: "오늘의 한마디",
  subtitle: "선택한 사령관에게 같은 지시를 한 번에 전달합니다.",
  backToStandupBtn: "점호로 돌아가기",
  backToStandupAria: "오늘의 한마디 닫고 점호로 돌아가기",

  // Compose step
  recipientsHeading: "전달 대상",
  selectedCount: "{selected} / {total}명 선택",
  selectAllBtn: "전체 선택",
  clearAllBtn: "선택 해제",
  selectAgendaBtn: "안건 있음 ({count})",
  agendaTag: "안건",
  noRecipients: "전달할 사령관이 없습니다.",
  messageLabel: "공통 지시 내용",
  messagePlaceholder: "오늘 점호에서 함께 공유할 지시나 기준을 입력하세요…",
  cancelBtn: "취소",
  reviewBtn: "대상·내용 확인",

  // Confirm step
  confirmHeading: "전송 전 최종 확인",
  confirmNotice: "선택한 {count}명의 대화에 전달합니다.",
  confirmTargetsLabel: "전달 대상 ({count}명)",
  confirmMessageLabel: "전달할 내용",
  confirmBackBtn: "수정하기",
  confirmSendBtn: "{count}명에게 전송",

  // Sending / Result step
  sendingHeading: "전달 중 ({done} / {total})",
  resultAllSentTitle: "{count}명 모두에게 전달했습니다",
  resultPartialTitle: "전달 완료 {sent}명 · 실패 {failed}명",
  resultUncertainTitle: "전달 완료 {sent}명 · 확인 필요 {uncertain}명",
  resultMixedTitle: "전달 완료 {sent}명 · 실패 {failed}명 · 확인 필요 {uncertain}명",
  resultFollowupHint: "각 대화에서 이어갈 수 있어요.",
  resultUncertainHint: "이미 전달됐을 수 있어 재시도에서 제외했어요. 다시 보내기 전에 대화를 확인하세요.",
  frozenMessageLabel: "지시 내용",

  // Status badges
  statusPending: "대기",
  statusSending: "전송 중…",
  statusSent: "전달됨",
  statusFailed: "실패",
  statusUncertain: "전달 여부 확인 필요",
  uncertainRowHint: "대화에서 확인",
  reasonCommodoreDisabled: "비활성 사령관",
  reasonCommodoreInactive: "응답 불가 상태",
  reasonUnknownCommodore: "대상을 찾을 수 없음",
  reasonInvalidRequest: "전달 요청 거절됨",
  reasonUnavailable: "전달 기능 사용 불가",
  reasonGenericRejected: "전달이 거절됨",

  // Result actions
  openChatBtn: "대화 열기",
  openChatAria: "{name} 기존 대화 열기",
  retryFailedBtn: "실패 {count}명만 재시도",
  retryingBtn: "재시도 중…",
  newNoteBtn: "새 한마디 작성",
  doneBtn: "점호로 돌아가기",
} as const satisfies MusterNoteMessageMap;

export type MusterNoteMessageKey = keyof typeof KO_MESSAGES;

const EN_MESSAGES: Readonly<Record<MusterNoteMessageKey, string>> = {
  entryBtn: "Muster Note",
  entryAria: "Open Muster Note composer",
  title: "Muster Note",
  subtitle: "Send the same instruction to selected Commodores.",
  backToStandupBtn: "Back to standup",
  backToStandupAria: "Close Muster Note and return to standup",

  // Compose step
  recipientsHeading: "Recipients",
  selectedCount: "{selected} / {total} selected",
  selectAllBtn: "Select all",
  clearAllBtn: "Clear",
  selectAgendaBtn: "Agenda only ({count})",
  agendaTag: "Agenda",
  noRecipients: "No commodores available.",
  messageLabel: "Shared instruction",
  messagePlaceholder: "Write the shared instruction or note for today's standup…",
  cancelBtn: "Cancel",
  reviewBtn: "Review & confirm",

  // Confirm step
  confirmHeading: "Confirm before sending",
  confirmNotice: "This will go to {count} selected chats.",
  confirmTargetsLabel: "Recipients ({count})",
  confirmMessageLabel: "Message",
  confirmBackBtn: "Back to edit",
  confirmSendBtn: "Send to {count}",

  // Sending / Result step
  sendingHeading: "Sending ({done} / {total})",
  resultAllSentTitle: "Delivered to all {count} commodores",
  resultPartialTitle: "Delivered {sent} · Failed {failed}",
  resultUncertainTitle: "Delivered {sent} · Unconfirmed {uncertain}",
  resultMixedTitle: "Delivered {sent} · Failed {failed} · Unconfirmed {uncertain}",
  resultFollowupHint: "Continue in each chat.",
  resultUncertainHint: "Unconfirmed messages may have arrived. They’re excluded from retries. Check each chat before resending.",
  frozenMessageLabel: "Instruction",

  // Status badges
  statusPending: "Pending",
  statusSending: "Sending…",
  statusSent: "Sent",
  statusFailed: "Failed",
  statusUncertain: "Unconfirmed",
  uncertainRowHint: "Check chat",
  reasonCommodoreDisabled: "Commodore disabled",
  reasonCommodoreInactive: "Commodore inactive",
  reasonUnknownCommodore: "Recipient unavailable",
  reasonInvalidRequest: "Request rejected",
  reasonUnavailable: "Delivery unavailable",
  reasonGenericRejected: "Delivery rejected",

  // Result actions
  openChatBtn: "Open chat",
  openChatAria: "Open existing chat with {name}",
  retryFailedBtn: "Retry {count} failed only",
  retryingBtn: "Retrying…",
  newNoteBtn: "New note",
  doneBtn: "Back to standup",
};

export type MusterNoteTranslate = (
  key: MusterNoteMessageKey,
  params?: Readonly<Record<string, string | number>>,
) => string;

export function getMusterNoteT(locale: ConsoleLocale | undefined): MusterNoteTranslate {
  const dict: Readonly<Record<MusterNoteMessageKey, string>> = locale === "en" ? EN_MESSAGES : KO_MESSAGES;
  return (key, params) => {
    let text = dict[key];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  };
}
