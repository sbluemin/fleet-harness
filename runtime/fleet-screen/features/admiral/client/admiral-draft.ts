import type { AdmiralReportRef } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { readConversationDraft, saveConversationDraft } from "../../commodore/client/conversation-draft.js";
import { useSyncExternalStore } from "react";
import { getFleetLead, requestTo, useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreReferenceInputProps, CommodoreReferenceValue } from "../../commodore/client/commodore-reference-input.js";
import { createComposerAttachments } from "../../execution/client/composer-primitives/attachment-store.js";
import { discardComposerAttachment, uploadComposerAttachment } from "../../execution/client/composer-primitives/attachments.js";

export interface AdmiralDraftReport extends AdmiralReportRef {
  readonly title: string;
}

interface AdmiralDraftValue extends CommodoreReferenceValue {
  /** 이 초안의 서버로 말을 보내는 중이다. 다른 함대에 다녀와도 같은 말을 또 보내지 않게 한다. */
  readonly sending: boolean;
  readonly report: AdmiralDraftReport | null;
}

// 타이핑할 때 대화 전체의 구독자를 깨우지 않도록 제독 상태와 따로 둔다.
function createAdmiralDraft(server: ServerStore | null) {
  const saved = readConversationDraft(server, "admiral");
  let composing = saved.composing ?? "chat";
  let value: AdmiralDraftValue = { text: saved.text, references: saved.references, report: saved.report ?? null, sending: false };
  const persist = () => saveConversationDraft(server, "admiral", { ...value, composing });
  const selectionMemory: NonNullable<CommodoreReferenceInputProps["selectionMemory"]> = { current: null };
  const subscribers = new Set<() => void>();
  const update = (next: AdmiralDraftValue): void => {
    const changed = next.text !== value.text || next.references !== value.references || next.report !== value.report;
    value = next;
    if (changed) persist();
    for (const listener of [...subscribers]) listener();
  };
  server?.conversations?.onReset(() => {
    selectionMemory.current = null;
    composing = "chat";
    update({ text: "", references: [], sending: false, report: null });
  });
  // 올리는 사이 다른 함대로 가도 첨부는 이 초안의 서버에 남는다.
  const request = (path: string, init: RequestInit) => requestTo(server, `/api/v1${path}`, init);
  let inComposition = false;
  const compositionWaiters = new Set<() => void>();
  return {
    selectionMemory,
    attachments: createComposerAttachments({
      upload: (file) => uploadComposerAttachment(file, request),
      discard: (id) => discardComposerAttachment(id, request),
    }),
    /** 이 서버에서 마지막으로 고른 입력창의 쓰임. 입안하려고 쓴 글이 돌아온 뒤 보통 말로 나가지 않게 한다. */
    get composing() { return composing; },
    set composing(next: "chat" | "plan") {
      if (next === composing) return;
      composing = next;
      persist();
    },
    read: () => value,
    subscribe(listener: () => void) {
      subscribers.add(listener);
      return () => { subscribers.delete(listener); };
    },
    set({ text, references }: CommodoreReferenceValue) {
      selectionMemory.current = null;
      update({ ...value, text, references });
    },
    setReport(report: AdmiralDraftReport | null) {
      if (value.report !== report) update({ ...value, report });
    },
    setSending(sending: boolean) {
      if (value.sending !== sending) update({ ...value, sending });
    },
    /** 이 초안을 쓰는 입력칸이 한글을 조합하기 시작했거나 끝냈다. */
    setComposition(active: boolean) {
      inComposition = active;
      if (active) return;
      for (const resolve of compositionWaiters) resolve();
      compositionWaiters.clear();
    },
    /** 한글을 조합하는 중에 입력칸의 글을 바꾸면 조합하던 글자가 빠지거나 겹친다. 이어지는 조합까지 끝나기를 기다린다. */
    async compositionSettled() {
      while (inComposition) {
        await new Promise<void>((resolve) => { compositionWaiters.add(resolve); });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
  };
}

/** 쓰던 글과 첨부는 화면을 닫거나 다른 함대로 가도 그 서버에 남는다. 서버를 목록에서 빼면 함께 사라진다. */
const drafts = createServerBucket({
  key: "admiral:draft",
  create: createAdmiralDraft,
  dispose: (draft) => draft.attachments.dispose({ remoteDiscard: false }),
});

/** 그 대표의 초안. */
export const admiralDraftOf = drafts.of;

/** 지금 보는 함대의 초안. */
export function readAdmiralDraft() {
  return drafts.of(getFleetLead());
}

function useLeadDraft() {
  return drafts.of(useFleetLead());
}

/** 글을 뺀 초안. 글자를 칠 때마다 다시 그리지 않는다. */
export function useAdmiralDraftLinks() {
  const draft = useLeadDraft();
  const sending = useSyncExternalStore(draft.subscribe, () => draft.read().sending, () => draft.read().sending);
  const report = useSyncExternalStore(draft.subscribe, () => draft.read().report, () => draft.read().report);
  return { draft, sending, report };
}

export function useAdmiralDraft() {
  const draft = useLeadDraft();
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  return { draft, value };
}
