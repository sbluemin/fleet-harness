import { composeQuotedPrompt, composerQuoteValues, createComposerQuotes, type ComposerQuoteItem } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { getServerConsoleState, objectiveRecordsIncludingNested, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../../../core/client/src/integration/types.js";
import { onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { createComposerAttachments, type ComposerAttachmentNotice, type ComposerAttachmentRecord, type ComposerAttachments } from "./composer-primitives/attachment-store.js";

import { discardLaunchAttachment, messageAgentSession, uploadLaunchAttachment } from "./agent/api.js";

interface ComposerDraft {
  readonly text: string;
  readonly revision: number;
  readonly attachments: readonly ComposerAttachmentRecord[];
  readonly attachmentNotice: ComposerAttachmentNotice | null;
  /** 다른 표면(파일 문서 등)이 붙인 인용 칩. 보낼 때 프롬프트 끝에 합성된다. */
  readonly quotes: readonly ComposerQuoteItem[];
  readonly sending: boolean;
  readonly sentEpoch: number;
  readonly failed: boolean;
}

export const OBJECTIVE_VIEW_STATE_RETAIN_KEY = "execution:view-state";

type ComposerDraftStore = ReturnType<typeof createComposerDraft>;

interface ObjectiveViewStateBucket {
  readonly drafts: Map<string, ComposerDraftStore>;
}

function createBucket(): ObjectiveViewStateBucket {
  return {
    drafts: new Map(),
  };
}

function disposeBucket(bucket: ObjectiveViewStateBucket): void {
  // 서버 스토어가 사라질 때는 원격 DELETE를 보내지 않고 로컬 미리보기·상태만 비운다.
  for (const draft of bucket.drafts.values()) draft.dispose({ remoteDiscard: false });
  bucket.drafts.clear();
}

// 본문은 레이아웃 경계에서 내려간다. 사용자 입력 초안만 서버별 `ServerStore.retain` 메모리에 남기며,
// DOM·React 콜백·소켓은 담지 않는다. 전송과 업로드의 결말도 이 상태가 소유한다.
const objectiveViewStateBucket = createServerBucket<ObjectiveViewStateBucket>({
  key: OBJECTIVE_VIEW_STATE_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(server: ServerStore | null): ObjectiveViewStateBucket {
  return objectiveViewStateBucket.of(server);
}

function createComposerDraft(objectiveId: string, server: ServerStore | null) {
  const attachments: ComposerAttachments = createComposerAttachments({
    upload: (file) => uploadLaunchAttachment(file, undefined, server),
    discard: (id) => discardLaunchAttachment(id, undefined, server),
  });
  const quotes = createComposerQuotes();
  const selectionMemory: { current: { start: number; end: number; direction?: "forward" | "backward" | "none" } | null } = { current: null };
  let current: Omit<ComposerDraft, "attachments" | "attachmentNotice" | "quotes"> = { text: "", revision: 0, sending: false, sentEpoch: 0, failed: false };
  let disposed = false;
  const listeners = new Set<() => void>();
  // useSyncExternalStore는 스냅샷 참조가 같으면 멈춘다. 매 읽기마다 새 객체를 만들면 렌더가 끝나지 않는다.
  let view: ComposerDraft = { ...current, attachments: [], attachmentNotice: null, quotes: [] };
  const publish = (): void => {
    if (disposed) return;
    const snap = attachments.read();
    view = { ...current, attachments: snap.items, attachmentNotice: snap.notice, quotes: quotes.read() };
    for (const listener of listeners) listener();
  };
  const update = (patch: Partial<typeof current>): void => {
    if (disposed) return;
    current = { ...current, ...patch };
    publish();
  };
  attachments.subscribe(publish);
  quotes.subscribe(publish);
  const read = (): ComposerDraft => view;
  return {
    attachments,
    quotes,
    selectionMemory,
    read,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setText: (text: string) => {
      selectionMemory.current = null;
      update({ text, revision: current.revision + 1, failed: false });
    },
    addFile: (file: File) => { attachments.add([file]); },
    removeAttachment: (key: string) => { attachments.remove(key); },
    send: async (text: string, clientSendId?: string): Promise<false | { readonly queueId?: string }> => {
      if (disposed || current.sending || attachments.read().uploading) return false;
      const revision = current.revision;
      const sent = attachments.read().items;
      const sentKeys = sent.map((entry) => entry.key);
      const ids = attachments.ids();
      const sentQuotes = quotes.read();
      update({ sending: true, failed: false });
      try {
        // 인용은 문면 끝 줄로 합성된다 — 서버가 말풍선 문면에서 그 줄을 떼어 칩으로 기록한다(`splitQuotedPrompt`).
        const queueId = await messageAgentSession(objectiveId, composeQuotedPrompt(text, composerQuoteValues(sentQuotes)), ids.length > 0 ? ids : undefined, undefined, server, clientSendId);
        if (disposed) return {};
        attachments.releaseSent(sentKeys);
        quotes.releaseSent(sentQuotes.map((quote) => quote.key));
        update({
          ...(current.revision === revision ? { text: "", revision: revision + 1 } : {}),
          sentEpoch: current.sentEpoch + 1,
        });
        if (current.revision === revision + 1) selectionMemory.current = null;
        return { queueId };
      } catch (error) {
        if (attachments.noteSendFailure(error, ids) !== "expired") update({ failed: true });
        return false;
      } finally {
        update({ sending: false });
      }
    },
    dispose: (options?: { readonly remoteDiscard?: boolean }) => {
      disposed = true;
      attachments.dispose(options);
      quotes.clear();
      selectionMemory.current = null;
      current = { text: "", revision: 0, sending: false, sentEpoch: 0, failed: false };
      view = { ...current, attachments: [], attachmentNotice: null, quotes: [] };
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
  };
}

export function getComposerDraft(objectiveId: string, server: ServerStore | null): ComposerDraftStore {
  const bucket = getBucket(server);
  let draft = bucket.drafts.get(objectiveId);
  if (!draft) { draft = createComposerDraft(objectiveId, server); bucket.drafts.set(objectiveId, draft); }
  return draft;
}

export function disposeObjectiveViewState(objectiveId: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  bucket.drafts.get(objectiveId)?.dispose();
  bucket.drafts.delete(objectiveId);
}

/** 머신마다 목록에서 사라진 목표의 초안을 거둔다. */
export function installObjectiveViewState(
  onLiveIds?: (liveIds: ReadonlySet<string>, server: ServerStore) => void,
): () => void {
  return onEveryMachine((server) => {
    let roots: readonly ObjectiveRecord[] | null = null;
    const prune = () => {
      const state = getServerConsoleState(server);
      // 아직 읽지 못한 목록으로는 초안을 지우지 않는다.
      if (!state.objectiveRecordsHydrated || state.objectiveRecords === roots) return;
      roots = state.objectiveRecords;
      const ids = new Set(objectiveRecordsIncludingNested(state).map((record) => record.id));
      for (const id of [...getBucket(server).drafts.keys()]) {
        if (!ids.has(id)) disposeObjectiveViewState(id, server);
      }
      onLiveIds?.(ids, server);
    };
    prune();
    return subscribeServerConsoleState(server, prune);
  });
}
