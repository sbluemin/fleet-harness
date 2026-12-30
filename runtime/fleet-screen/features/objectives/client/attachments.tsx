import { useRef } from "react";

import type { Translate } from "@fleet-console/i18n";

import type { ObjectiveAttachment, Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { ObjectiveMessageKey } from "./i18n/index.js";
import { openAttachmentViewer } from "./evidence-viewer.js";
import { attachmentFileUrl } from "./file-urls.js";

/** 브리핑 첨부 — 이미지가 있을 때만 본문 위에 번호 배지 썸네일 띠가 선다. 누르면 크게 보고, × 로 지운다. 이미지는 id 로 받아 온다 — 경로는 브라우저에 오지 않는다. */

type T = Translate<ObjectiveMessageKey>;

function resolveAttachmentImageSrc(objectiveId: string, attachmentId: string, server: ServerStore | null): string {
  const path = attachmentFileUrl(objectiveId, attachmentId);
  return server?.mediaUrl(path) ?? path;
}

const CloseGlyph = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;

export function NoteAttachments({ objective, t, touchable, onRemove }: {
  readonly objective: Objective;
  readonly t: T;
  readonly touchable: boolean;
  readonly onRemove: (attachment: ObjectiveAttachment) => void;
}) {
  // 크게 보기는 결과물 창의 「브리핑」 모드가 맡는다. 썸네일 단추가 창을 연 주인이어서 닫으면 그 썸네일로 초점이 돌아간다.
  const machine = useMachine();
  const thumbRefs = useRef(new Map<string, HTMLButtonElement>());
  const attachments = objective.attachments ?? [];
  const label = (attachment: ObjectiveAttachment) => t("objectives.att.label", { n: attachment.n });
  if (attachments.length === 0) return null;
  return (
    <div className="objectives-att">
      <div className="objectives-att-strip">
        {attachments.map((attachment) => (
          <div key={attachment.id} className="objectives-att-thumb">
            <button type="button" className="objectives-att-open" aria-label={t("objectives.att.open", { label: label(attachment), name: attachment.name })} title={`${label(attachment)} · ${attachment.name}`} ref={(node) => { if (node) thumbRefs.current.set(attachment.id, node); else thumbRefs.current.delete(attachment.id); }} onClick={() => openAttachmentViewer(objective.id, attachment.id, thumbRefs.current.get(attachment.id) ?? null, { server: machine })}>
              <img src={resolveAttachmentImageSrc(objective.id, attachment.id, machine)} alt="" loading="lazy" draggable={false} />
            </button>
            <span className="objectives-att-n" aria-hidden="true">{attachment.n}</span>
            {touchable ? <button type="button" className="objectives-att-x" aria-label={t("objectives.att.remove", { label: label(attachment) })} title={t("objectives.att.remove", { label: label(attachment) })} onClick={() => onRemove(attachment)}><CloseGlyph /></button> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
