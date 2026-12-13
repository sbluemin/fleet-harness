import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { openAttachmentWindow, openResultWindow, openSharedFolderWindow, resetResultWindow } from "./result-window.js";

export interface EvidenceViewerCallbacks {
  readonly onSelectResult?: (resultId: string) => void;
  readonly onSelectShared?: (path: string) => void;
  readonly onSelectAttachment?: (attachmentId: string) => void;
  readonly onClose?: () => void;
}

/**
 * 공용 전체 확대 뷰어 어댑터 계약.
 * Track A(`공용 뷰어·경계 구현자`)가 `openUnifiedViewer` 기반 본 구현으로 교체하고 `result-window.tsx`를 제거한다.
 */
export function openResultViewer(
  objectiveId: string,
  resultId: string = "",
  opener: HTMLElement | null = null,
  _callbacks?: EvidenceViewerCallbacks,
): void {
  openResultWindow(objectiveId, resultId, opener);
}

export function openSharedFolderViewer(
  objectiveId: string,
  entries: readonly SharedFolderEntry[],
  path: string,
  opener: HTMLElement | null = null,
  _callbacks?: EvidenceViewerCallbacks,
): void {
  openSharedFolderWindow(objectiveId, entries, path, opener);
}

export function openAttachmentViewer(
  objectiveId: string,
  attachmentId: string,
  opener: HTMLElement | null = null,
  _callbacks?: EvidenceViewerCallbacks,
): void {
  openAttachmentWindow(objectiveId, attachmentId, opener);
}

export function resetEvidenceViewer(): void {
  resetResultWindow();
}
