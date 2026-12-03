import { composeQuotedPrompt, composerQuoteValues, createComposerQuotes, type ComposerQuoteItem } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { getServerConsoleState } from "../../../core/client/src/integration/store.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { createComposerAttachments, type ComposerAttachmentNotice, type ComposerAttachmentRecord, type ComposerAttachments } from "./composer-primitives/attachment-store.js";
import type { ClientConsoleStateCapability } from "../../workspace/shared/console-state.js";

import { discardLaunchAttachment, messageAgentSession, uploadLaunchAttachment } from "./agent/api.js";

export interface ComposerDraftAttachment {
  readonly key: string;
  readonly id: string | null;
  readonly name: string;
  readonly previewUrl: string;
  readonly uploading: boolean;
}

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

export interface TerminalViewPosition {
  readonly generation?: number;
  readonly following: boolean;
  readonly bottomDistance: number;
}

export const OBJECTIVE_VIEW_STATE_RETAIN_KEY = "execution:view-state";

type ComposerDraftStore = ReturnType<typeof createComposerDraft>;

interface ObjectiveViewStateBucket {
  readonly drafts: Map<string, ComposerDraftStore>;
  readonly terminalPositions: Map<string, TerminalViewPosition>;
  liveObjectiveIds: ReadonlySet<string> | null;
}

function createBucket(): ObjectiveViewStateBucket {
  return {
    drafts: new Map(),
    terminalPositions: new Map(),
    liveObjectiveIds: null,
  };
}

function disposeBucket(bucket: ObjectiveViewStateBucket): void {
  bucket.liveObjectiveIds = null;
  // 서버 스토어 해제(전환·언마운트)에서는 원격 DELETE를 보내지 않고 로컬 미리보기·상태만 비운다.
  for (const draft of bucket.drafts.values()) draft.dispose({ remoteDiscard: false });
  bucket.drafts.clear();
  bucket.terminalPositions.clear();
}

// 본문은 레이아웃 경계에서 내려간다. 사용자 입력과 읽던 좌표만 서버별 `ServerStore.retain` 메모리에 남기며,
// DOM·React 콜백·소켓·xterm은 담지 않는다. 전송과 업로드의 결말도 이 상태가 소유한다.
const objectiveViewStateBucket = createServerBucket<ObjectiveViewStateBucket>({
  key: OBJECTIVE_VIEW_STATE_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(targetStore?: ServerStore | null): ObjectiveViewStateBucket {
  return objectiveViewStateBucket.current(targetStore);
}

function createComposerDraft(objectiveId: string, originatingStore: ServerStore | null) {
  const attachments: ComposerAttachments = createComposerAttachments({
    upload: (file) => uploadLaunchAttachment(file, undefined, originatingStore),
    discard: (id) => discardLaunchAttachment(id, undefined, originatingStore),
  });
  const quotes = createComposerQuotes();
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
    read,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setText: (text: string) => update({ text, revision: current.revision + 1, failed: false }),
    addFile: (file: File) => { attachments.add([file]); },
    removeAttachment: (key: string) => { attachments.remove(key); },
    send: async (text: string): Promise<boolean> => {
      if (disposed || current.sending || attachments.read().uploading) return false;
      const revision = current.revision;
      const sent = attachments.read().items;
      const sentKeys = sent.map((entry) => entry.key);
      const ids = attachments.ids();
      const sentQuotes = quotes.read();
      update({ sending: true, failed: false });
      try {
        // 인용은 문면 끝 줄로 합성된다 — 서버가 말풍선 문면에서 그 줄을 떼어 칩으로 기록한다(`splitQuotedPrompt`).
        await messageAgentSession(objectiveId, composeQuotedPrompt(text, composerQuoteValues(sentQuotes)), ids.length > 0 ? ids : undefined, undefined, originatingStore);
        if (disposed) return true;
        attachments.releaseSent(sentKeys);
        quotes.releaseSent(sentQuotes.map((quote) => quote.key));
        update({
          ...(current.revision === revision ? { text: "", revision: revision + 1 } : {}),
          sentEpoch: current.sentEpoch + 1,
        });
        return true;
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
      current = { text: "", revision: 0, sending: false, sentEpoch: 0, failed: false };
      view = { ...current, attachments: [], attachmentNotice: null, quotes: [] };
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
  };
}

export function getComposerDraft(objectiveId: string, targetStore?: ServerStore | null): ComposerDraftStore {
  const { server: store, bucket } = objectiveViewStateBucket.resolve(targetStore);
  let draft = bucket.drafts.get(objectiveId);
  if (!draft) { draft = createComposerDraft(objectiveId, store); bucket.drafts.set(objectiveId, draft); }
  return draft;
}

export function readTerminalViewPosition(objectiveId: string, targetStore?: ServerStore | null): TerminalViewPosition | undefined {
  return getBucket(targetStore).terminalPositions.get(objectiveId);
}

export function saveTerminalViewPosition(objectiveId: string, position: TerminalViewPosition, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  // 삭제 알림이 React cleanup보다 먼저 온 경우에도 늦은 본문 정리가 항목을 되살리지 않는다.
  if (bucket.liveObjectiveIds !== null && !bucket.liveObjectiveIds.has(objectiveId)) return;
  bucket.terminalPositions.set(objectiveId, position);
}

export function disposeObjectiveViewState(objectiveId: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.drafts.get(objectiveId)?.dispose();
  bucket.drafts.delete(objectiveId);
  bucket.terminalPositions.delete(objectiveId);
}

export function installObjectiveViewState(consoleState: ClientConsoleStateCapability): () => void {
  const prune = () => {
    const { server: activeStore, bucket } = objectiveViewStateBucket.resolve();
    const ids = new Set(consoleState.getObjectiveRecords({ nested: true }).map((objectiveRecord) => objectiveRecord.id));
    // 아직 수화되지 않은 서버의 첫 빈 목록으로는 전환 직후 초안을 지우지 않는다(자기 서버 수화 후나 기존 목록 변화에서만 정리).
    if (bucket.liveObjectiveIds === null && activeStore !== null && !getServerConsoleState(activeStore).bootstrapped && ids.size === 0) return;
    bucket.liveObjectiveIds = ids;
    for (const id of new Set([...bucket.drafts.keys(), ...bucket.terminalPositions.keys()])) {
      if (!ids.has(id)) disposeObjectiveViewState(id, activeStore);
    }
  };
  const unsubscribe = consoleState.subscribe(prune);
  prune();
  return () => {
    unsubscribe();
  };
}
