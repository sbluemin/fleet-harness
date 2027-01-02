import type { ConsoleLocale } from "@fleet-console/i18n";

type MusterNoteMessageMap = Readonly<Record<string, string>>;

const KO_MESSAGES = {
  title: "오늘의 한마디",

  recipientsHeading: "받는 사람",
  selectedCount: "받는 사람 {selected}명",
  selectAllBtn: "모두",
  clearAllBtn: "비우기",
  selectAgendaBtn: "정할 것 있는 사람",
  noRecipients: "보낼 사령관이 없어요.",
  messagePlaceholder: "오늘 점호에서 모두에게 할 말",
  cancelBtn: "돌아가기",
  sendBtn: "{count}명에게 보내기",

  sendingHeading: "보내는 중 ({done}/{total})",
  resultAllSentTitle: "{count}명에게 보냈어요",
  resultPartialTitle: "{sent}명에게 보냈고 {failed}명에게는 못 보냈어요",
  resultUncertainTitle: "{sent}명에게 보냈고 {uncertain}명은 확인이 필요해요",
  resultMixedTitle: "{sent}명에게 보냈고 {failed}명에게는 못 보냈어요. {uncertain}명은 확인이 필요해요",
  resultFollowupHint: "답은 각 사령관의 대화로 와요.",
  resultUncertainHint: "이미 갔을 수 있는 사람에게는 다시 보내지 않아요. 대화에서 먼저 확인해 주세요.",

  statusPending: "차례 기다림",
  statusSending: "보내는 중",
  statusSent: "보냄",
  statusFailed: "못 보냄",
  statusUncertain: "확인 필요",
  uncertainRowHint: "갔는지 대화에서 확인해 주세요",
  reasonCommodoreDisabled: "꺼져 있는 사령관이에요",
  reasonCommodoreInactive: "지금은 답할 수 없는 사령관이에요",
  reasonUnknownCommodore: "사령관을 찾을 수 없어요",
  reasonInvalidRequest: "보낼 수 없는 글이에요",
  reasonUnavailable: "지금은 보낼 수 없어요",
  reasonGenericRejected: "보내지 못했어요",

  openChatBtn: "대화",
  openChatAria: "{name}의 대화 열기",
  retryFailedBtn: "못 보낸 {count}명에게 다시",
  retryingBtn: "다시 보내는 중",
  newNoteBtn: "새로 쓰기",
  doneBtn: "점호로 돌아가기",
} as const satisfies MusterNoteMessageMap;

export type MusterNoteMessageKey = keyof typeof KO_MESSAGES;

const EN_MESSAGES: Readonly<Record<MusterNoteMessageKey, string>> = {
  title: "Note to all",

  recipientsHeading: "Recipients",
  selectedCount: "To {selected}",
  selectAllBtn: "Everyone",
  clearAllBtn: "Clear",
  selectAgendaBtn: "Those with something to decide",
  noRecipients: "No Commodores to send to.",
  messagePlaceholder: "What to tell everyone in today's standup",
  cancelBtn: "Back",
  sendBtn: "Send to {count}",

  sendingHeading: "Sending ({done}/{total})",
  resultAllSentTitle: "Sent to {count}",
  resultPartialTitle: "Sent to {sent}, not sent to {failed}",
  resultUncertainTitle: "Sent to {sent}, {uncertain} to check",
  resultMixedTitle: "Sent to {sent}, not sent to {failed}, {uncertain} to check",
  resultFollowupHint: "Answers arrive in each Commodore's chat.",
  resultUncertainHint: "Messages that may have arrived are not sent again. Check those chats first.",

  statusPending: "Waiting",
  statusSending: "Sending",
  statusSent: "Sent",
  statusFailed: "Not sent",
  statusUncertain: "Check",
  uncertainRowHint: "Check the chat to see if it arrived",
  reasonCommodoreDisabled: "This Commodore is turned off",
  reasonCommodoreInactive: "This Commodore can't answer right now",
  reasonUnknownCommodore: "Commodore not found",
  reasonInvalidRequest: "This message can't be sent",
  reasonUnavailable: "Sending is not available right now",
  reasonGenericRejected: "Not sent",

  openChatBtn: "Chat",
  openChatAria: "Open the chat with {name}",
  retryFailedBtn: "Try {count} again",
  retryingBtn: "Trying again",
  newNoteBtn: "Write another",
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
