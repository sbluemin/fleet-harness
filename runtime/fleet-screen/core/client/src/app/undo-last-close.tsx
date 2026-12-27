import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, undoObjectiveArchive } from "../../../../features/execution/client/objective-records.js";
import { Toast } from "../chrome/components/toast.js";
import { useT, type CoreMessageKey } from "../i18n/index.js";
import { fetchObjectiveRecords, restoreDeletion, type DeferredDeletionReceipt } from "../integration/api.js";
import { appendPendingUndo, archiveUndo, deletionUndo, latestPendingUndo, undoCountdownSeconds, type PendingUndo } from "../integration/deletion-undo.js";
import type { ArchiveOutcome } from "../integration/objective-actions.js";
import { hydrateObjectiveRecords, hydrateServerObjectiveRecords } from "../integration/store.js";
import type { ServerStore } from "../runtime/server-store.js";

const UNDO_WINDOW_MS = 8_000;
const UNDO_NOTICE_AUTO_DISMISS_MS = 8_000;

export interface UndoLastClose {
  /** 지금 되돌릴 수 있는 가장 최근의 일. */
  readonly active: PendingUndo | null;
  readonly clock: number;
  /** 보관·되돌리기가 거절됐을 때의 짧은 안내 — 조용히 삼키지 않는다. */
  readonly notice: CoreMessageKey | null;
  readonly dismissNotice: () => void;
  readonly enqueueDeletion: (deletion: DeferredDeletionReceipt | null) => void;
  readonly enqueueArchive: (outcome: ArchiveOutcome) => void;
  readonly undo: () => void;
  readonly canUndo: () => boolean;
  readonly lastKind: () => PendingUndo["kind"] | null;
}

/** 토스트와 ⌘Z가 되돌리는 보관과 삭제. 콘솔과 컴패니언이 함께 쓴다. 서버를 바꾸면 비운다. */
export function useUndoLastClose(activeServer: ServerStore | null): UndoLastClose {
  const serverKey = activeServer?.id ?? null;
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  const [undoServerKey, setUndoServerKey] = useState(serverKey);
  const [pendingUndos, setPendingUndos] = useState<readonly PendingUndo[]>([]);
  const [clock, setClock] = useState(Date.now());
  const [notice, setNotice] = useState<{ readonly key: CoreMessageKey; readonly nonce: number } | null>(null);
  const pendingUndosRef = useRef(pendingUndos);
  const inFlightRef = useRef(false);
  if (undoServerKey !== serverKey) {
    setUndoServerKey(serverKey);
    if (pendingUndos.length > 0) setPendingUndos([]);
    if (notice !== null) setNotice(null);
    pendingUndosRef.current = [];
    inFlightRef.current = false;
  } else {
    pendingUndosRef.current = pendingUndos;
  }
  const sameServer = undoServerKey === serverKey;

  useEffect(() => {
    if (pendingUndos.length === 0) return;
    const updateClock = () => {
      const nextNow = Date.now();
      setClock(nextNow);
      setPendingUndos((current) => {
        const next = current.filter((entry) => entry.expiresAt > nextNow);
        pendingUndosRef.current = next;
        return next;
      });
    };
    updateClock();
    const timer = window.setInterval(updateClock, 100);
    return () => window.clearInterval(timer);
  }, [pendingUndos.length]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), UNDO_NOTICE_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const enqueue = useCallback((entry: PendingUndo) => {
    if (entry.expiresAt <= Date.now()) return;
    setClock(Date.now());
    setPendingUndos((current) => {
      const next = appendPendingUndo(current, entry);
      pendingUndosRef.current = next;
      return next;
    });
  }, []);

  const drop = useCallback((key: string) => {
    setPendingUndos((current) => {
      const next = current.filter((item) => item.key !== key);
      pendingUndosRef.current = next;
      return next;
    });
  }, []);

  const enqueueDeletion = useCallback((deletion: DeferredDeletionReceipt | null) => {
    if (deletion) enqueue(deletionUndo(deletion));
  }, [enqueue]);

  // 보관은 한 번에 끝난다 — 되돌리기 창은 토스트가 보이는 동안만이고, 그 뒤 복원은 보관함에서 한다.
  const enqueueArchive = useCallback((outcome: ArchiveOutcome) => {
    if (outcome.ok) enqueue(archiveUndo(outcome.receipt, Date.now() + UNDO_WINDOW_MS));
    else setNotice({ key: "chrome.toast.archiveFailed", nonce: Date.now() });
  }, [enqueue]);

  const undo = useCallback(() => {
    if (inFlightRef.current) return;
    const entry = latestPendingUndo(pendingUndosRef.current, Date.now());
    if (!entry) return;
    inFlightRef.current = true;
    const originServer = activeServerRef.current;
    const request = entry.kind === "archive"
      ? undoObjectiveArchive({ targetId: entry.receipt.targetId, archiveId: entry.receipt.archiveId })
      : restoreDeletion(entry.deletion.deletionId, undefined, originServer);
    void request
      .then(() => Promise.allSettled([fetchObjectiveRecords(null, undefined, originServer).then((records) => {
        if (originServer) hydrateServerObjectiveRecords(originServer, records);
        else hydrateObjectiveRecords(records);
      })]))
      .then(() => {
        if (originServer && activeServerRef.current !== originServer) return;
        drop(entry.key);
      })
      .catch((error: unknown) => {
        if (originServer && activeServerRef.current !== originServer) return;
        if (entry.kind === "archive") {
          // 다른 창에서 이미 복원·재보관·삭제됐다면 이 되돌리기는 더 이상 가리킬 것이 없다 — 사실대로 알리고 내린다.
          drop(entry.key);
          const code = error instanceof ApiError ? error.message : "";
          setNotice({ key: code === "archive_undo_conflict" || code === "unknown_objectiveRecord" ? "chrome.toast.archiveUndoStale" : "chrome.toast.archiveUndoFailed", nonce: Date.now() });
          return;
        }
        if (entry.expiresAt <= Date.now()) drop(entry.key);
      })
      .finally(() => {
        if (!originServer || activeServerRef.current === originServer) {
          inFlightRef.current = false;
        }
      });
  }, [drop]);

  const canUndo = useCallback(() => pendingUndosRef.current.some((entry) => entry.expiresAt > Date.now()), []);
  const lastKind = useCallback(() => latestPendingUndo(pendingUndosRef.current, Date.now())?.kind ?? null, []);
  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    active: sameServer ? latestPendingUndo(pendingUndos, clock) : null,
    clock,
    notice: sameServer ? notice?.key ?? null : null,
    dismissNotice,
    enqueueDeletion,
    enqueueArchive,
    undo,
    canUndo,
    lastKind,
  };
}

/** 되돌릴 일을 말하는 제목. */
export function useUndoTitle(entry: PendingUndo | null): string {
  const t = useT();
  if (entry === null) return "";
  if (entry.kind === "archive") {
    const count = entry.receipt.objectiveIds.length;
    return count > 1 ? t("chrome.toast.objectiveRecordsArchived", { count }) : t("chrome.toast.objectiveRecordArchived");
  }
  if (entry.deletion.kind !== "theater") return t("chrome.toast.objectiveRecordClosed");
  const archived = entry.deletion.archivedObjectiveCount ?? 0;
  return archived > 0 ? t("chrome.toast.theaterForgottenWithArchived", { count: archived }) : t("chrome.toast.theaterForgotten");
}

export function UndoToast({ undo, onOpenArchive }: { readonly undo: UndoLastClose; readonly onOpenArchive: () => void }) {
  const t = useT();
  const { active, clock } = undo;
  const title = useUndoTitle(active);
  return (
    <Toast
      open={active !== null}
      tone="undo"
      title={title}
      message={active ? t("chrome.toast.secondsRemaining", { count: undoCountdownSeconds(active, clock) }) : undefined}
      actionLabel={active?.kind === "archive" ? t("chrome.toast.archiveUndo") : t("chrome.toast.undo")}
      onAction={undo.undo}
      secondaryActionLabel={active?.kind === "archive" ? t("chrome.toast.openArchive") : undefined}
      onSecondaryAction={active?.kind === "archive" ? onOpenArchive : undefined}
      progress={active ? (active.expiresAt - clock) / UNDO_WINDOW_MS : undefined}
    />
  );
}

export function UndoNoticeToast({ undo }: { readonly undo: UndoLastClose }) {
  const t = useT();
  return <Toast open={undo.notice !== null} tone="warn" title={undo.notice ? t(undo.notice) : ""} onDismiss={undo.dismissNotice} />;
}
