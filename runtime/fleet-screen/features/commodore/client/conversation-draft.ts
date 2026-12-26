import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreReference, CommodoreReferenceValue } from "./commodore-reference-input.js";

type SavedDraft = CommodoreReferenceValue & { composing?: "chat" | "plan" };

function validReference(ref: CommodoreReference) {
  return typeof ref?.id === "string" && typeof ref.title === "string" &&
    (ref.kind === undefined || ["commodore", "taskforce", "plugin", "peerObjective", "operation", "tool", "tab"].includes(ref.kind)) &&
    (ref.kind !== "peerObjective" || typeof ref.commodoreId === "string") &&
    (ref.kind !== "operation" || typeof ref.emoji === "string");
}

export function readConversationDraft(server: ServerStore | null, key: string): SavedDraft {
  const raw = server?.conversations?.readDraft(key);
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (typeof value?.text === "string" && Array.isArray(value.references) && value.references.every(validReference)) {
        return { text: value.text, references: value.references, composing: value.composing === "plan" ? "plan" : "chat" };
      }
    } catch { /* 손상된 초안은 비운다. */ }
  }
  return { text: "", references: [] };
}

// 첨부 파일, 전송 중 표시와 오류는 새로고침으로 이어받지 않는다.
export function saveConversationDraft(server: ServerStore | null, key: string, { text, references, composing }: SavedDraft) {
  server?.conversations?.saveDraft(key, text ? JSON.stringify({ text, references, composing }) : null);
}
