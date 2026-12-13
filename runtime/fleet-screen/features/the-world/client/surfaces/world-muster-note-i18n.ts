import type { ConsoleLocale } from "@fleet-console/i18n";

type MusterNoteMessageMap = Readonly<Record<string, string>>;

const KO_MESSAGES = {
  entryBtn: "오늘의 한마디",
  entryAria: "오늘의 한마디 작성 열기",
  title: "오늘의 한마디",
  subtitle: "선택한 사령관의 기존 대화에 같은 지시를 개별 전달합니다. 단체방이나 새 목표는 만들지 않습니다.",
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
  confirmNotice: "아래 {count}명의 기존 대화에 각각 한 번씩 전달합니다. 미선택 사령관({unselected}명)에게는 보내지 않습니다.",
  confirmNoticeAll: "전체 {count}명의 기존 대화에 각각 한 번씩 전달합니다.",
  confirmTargetsLabel: "전달 대상 ({count}명)",
  confirmMessageLabel: "전달할 내용",
  confirmBackBtn: "수정하기",
  confirmSendBtn: "{count}명에게 전송",

  // Sending / Result step
  sendingHeading: "개별 전달 중 ({done} / {total})",
  sendingNotice: "전송이 끝날 때까지 대상과 내용이 고정됩니다.",
  resultAllSentTitle: "{count}명 모두에게 전달했습니다",
  resultPartialTitle: "전달 완료 {sent}명 · 실패 {failed}명",
  resultUncertainTitle: "전달 완료 {sent}명 · 확인 필요 {uncertain}명",
  resultMixedTitle: "전달 완료 {sent}명 · 실패 {failed}명 · 확인 필요 {uncertain}명",
  resultFollowupHint: "후속 논의는 각 사령관의 기존 대화에서 이어갈 수 있습니다.",
  resultUncertainHint: "응답을 받지 못한 대상은 이미 전달됐을 수 있어 자동·일괄 재시도에서 제외했습니다. 기존 대화에서 먼저 확인하세요.",
  frozenMessageLabel: "지시 내용",

  // Status badges
  statusPending: "대기",
  statusSending: "전송 중…",
  statusSent: "전달됨",
  statusFailed: "실패",
  statusUncertain: "전달 여부 확인 필요",
  uncertainRowHint: "응답 유실 · 대화에서 확인",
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
  subtitle: "Delivers one shared instruction to each selected commodore's existing chat. No group chat or new objective is created.",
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
  confirmNotice: "Sends once to each of the {count} selected commodores' existing chats. {unselected} unselected will not receive it.",
  confirmNoticeAll: "Sends once to all {count} commodores' existing chats.",
  confirmTargetsLabel: "Recipients ({count})",
  confirmMessageLabel: "Message",
  confirmBackBtn: "Back to edit",
  confirmSendBtn: "Send to {count}",

  // Sending / Result step
  sendingHeading: "Delivering ({done} / {total})",
  sendingNotice: "Recipients and message are locked until delivery finishes.",
  resultAllSentTitle: "Delivered to all {count} commodores",
  resultPartialTitle: "Delivered {sent} · Failed {failed}",
  resultUncertainTitle: "Delivered {sent} · Unconfirmed {uncertain}",
  resultMixedTitle: "Delivered {sent} · Failed {failed} · Unconfirmed {uncertain}",
  resultFollowupHint: "Continue follow-up directly in each commodore's existing conversation.",
  resultUncertainHint: "Unconfirmed recipients may already have received the message and are excluded from retry. Check their existing chat first.",
  frozenMessageLabel: "Instruction",

  // Status badges
  statusPending: "Pending",
  statusSending: "Sending…",
  statusSent: "Sent",
  statusFailed: "Failed",
  statusUncertain: "Unconfirmed",
  uncertainRowHint: "Response lost · check chat",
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
