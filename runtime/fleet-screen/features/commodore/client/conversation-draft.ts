import type { DeliveryDraft } from "../../execution/client/composer-primitives/message-delivery.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreReference, CommodoreReferenceValue } from "./commodore-reference-input.js";

type SavedDraft = CommodoreReferenceValue & {
  pendingRecipient?: string;
  composing?: "chat" | "plan";
  report?: { readonly seq: number; readonly delegationId: string; readonly title: string } | null;
};

function validReference(ref: CommodoreReference) {
  return typeof ref?.id === "string" && typeof ref.title === "string" &&
    (ref.kind === undefined || ["commodore", "taskforce", "plugin", "peerObjective", "operation", "tool", "tab"].includes(ref.kind)) &&
    (ref.kind !== "peerObjective" || typeof ref.commodoreId === "string") &&
    (ref.kind !== "operation" || typeof ref.emoji === "string");
}

export function captureConversationDraft({ text, references, composing, report }: SavedDraft) {
  return { text, data: JSON.stringify({ references, composing, report }) };
}

export function restoreConversationDraft({ text, data }: DeliveryDraft): SavedDraft {
  return parseConversationDraft(data ?? null, text);
}

export function readConversationDraft(server: ServerStore | null, key: string): SavedDraft {
  return parseConversationDraft(server?.conversations?.readDraft(key) ?? null);
}

function parseConversationDraft(raw: string | null, text?: string): SavedDraft {
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (typeof (text ?? value?.text) === "string" && Array.isArray(value?.references) && value.references.every(validReference)) {
        const link = value.report;
        const report = Number.isSafeInteger(link?.seq) && link.seq > 0 && typeof link.delegationId === "string" &&
          link.delegationId.length > 0 && link.delegationId.length <= 128 && typeof link.title === "string"
          ? { seq: link.seq, delegationId: link.delegationId, title: link.title } : null;
        const pendingRecipient = typeof value.pendingRecipient === "string" && value.pendingRecipient.length > 0
          ? value.pendingRecipient : null;
        return { ...(pendingRecipient ? { pendingRecipient } : {}), text: text ?? value.text, references: value.references, report, composing: value.composing === "plan" ? "plan" : "chat" };
      }
    } catch { /* 손상된 초안은 비운다. */ }
  }
  return { text: text ?? "", references: [] };
}

// 첨부 파일, 전송 중 표시와 오류는 새로고침으로 이어받지 않는다.
export function saveConversationDraft(server: ServerStore | null, key: string, { text, references, composing, report, pendingRecipient }: SavedDraft) {
  server?.conversations?.saveDraft(key, text || report ? JSON.stringify({ text, references, composing, report, pendingRecipient }) : null);
}
