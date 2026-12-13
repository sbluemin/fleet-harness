import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { AttachImageIcon } from "../../execution/client/composer-primitives/icons.js";
import type { Translate } from "@fleet-console/i18n";
import { getConsoleAreaPopupRoot, getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { PopupPortal } from "@fleet-console/ui/popup-layer";

import type { ObjectiveAttachment, Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, isNoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { ObjectiveMessageKey } from "./i18n/index.js";
import { openAttachmentViewer } from "./evidence-viewer.js";
import { attachmentFileUrl } from "./file-urls.js";

/**
 * 브리핑 첨부 — 붙이는 입구는 브리핑 머리의 첨부 글리프 하나다(채팅 컴포저와 같은 그림). 형식·크기 안내는 그 글리프의 말풍선이 진다.
 * 이미지가 있을 때만 본문 위에 번호 배지 썸네일 띠가 선다 — 빈 브리핑에 초점이 와도 자리를 밀지 않는다.
 * 메모에 붙여넣거나 구획에 끌어오면 여기로 들어오고, 누르면 크게 보고, × 로 지운다. 이미지는 id 로 받아 온다 — 경로는 브라우저에 오지 않는다.
 */

const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const ACCEPT = [...TYPES].join(",");
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_COUNT = 20;
type T = Translate<ObjectiveMessageKey>;

function resolveAttachmentImageSrc(objectiveId: string, attachmentId: string, serverStore: ServerStore | null): string {
  const path = attachmentFileUrl(objectiveId, attachmentId);
  return (serverStore ?? getActiveServer())?.mediaUrl(path) ?? path;
}

/** 클립보드·끌어놓기에서 이미지 파일만 고른다. */
export function imageFiles(list: FileList | readonly File[] | null | undefined): File[] {
  return [...(list ?? [])].filter((file) => file.type.startsWith("image/"));
}

/** 올리기 — 형식·크기·개수를 먼저 보고 하나씩 보낸다. 시작 서버에 묶어 전환 중에도 끝까지 올리고, 항목 갱신은 `objectives:objective` 사건으로 들어온다. */
export function useAttachmentUpload(objective: Objective, t: T) {
  const activeServer = useOptionalActiveServerStore();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(0);
  const mountedRef = useRef(true);
  const activeServerRef = useRef(activeServer);
  const objectiveIdRef = useRef(objective.id);
  activeServerRef.current = activeServer;
  objectiveIdRef.current = objective.id;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setError(null);
    setSending(0);
  }, [activeServer, objective.id]);

  const upload = useCallback(async (files: readonly File[]) => {
    const originatingViewServer = activeServer;
    const originatingServer = activeServer ?? getActiveServer();
    const targetObjectiveId = objective.id;
    const isStillViewingOrigin = () =>
      mountedRef.current
      && activeServerRef.current === originatingViewServer
      && objectiveIdRef.current === targetObjectiveId;
    if (isStillViewingOrigin()) setError(null);
    let room = MAX_COUNT - (objective.attachments?.length ?? 0);
    for (const file of files) {
      if (!TYPES.has(file.type)) { if (isStillViewingOrigin()) setError(t("objectives.att.errType", { name: file.name })); continue; }
      if (file.size > MAX_BYTES) { if (isStillViewingOrigin()) setError(t("objectives.att.errSize", { name: file.name })); continue; }
      if (room <= 0) { if (isStillViewingOrigin()) setError(t("objectives.att.errCount")); break; }
      room -= 1;
      if (isStillViewingOrigin()) setSending((value) => value + 1);
      try {
        const path = `/api/v1/objectives/attachment/add?objectiveId=${encodeURIComponent(targetObjectiveId)}&name=${encodeURIComponent(file.name)}`;
        const init: RequestInit = { method: "POST", headers: { "Content-Type": file.type }, body: file };
        const response = await requestServer(path, init, originatingServer);
        if (!response.ok && isStillViewingOrigin()) {
          const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
          setError(code === "attachment_type" ? t("objectives.att.errType", { name: file.name }) : code === "attachment_too_large" ? t("objectives.att.errSize", { name: file.name }) : code === "too_many_attachments" ? t("objectives.att.errCount") : t("objectives.att.errFailed", { name: file.name, code }));
        }
      } catch (error) {
        if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) break;
        if (isStillViewingOrigin()) setError(t("objectives.att.errFailed", { name: file.name, code: "network" }));
      }
      finally { if (isStillViewingOrigin()) setSending((value) => Math.max(0, value - 1)); }
    }
  }, [activeServer, objective.attachments?.length, objective.id, t]);
  return { upload, error, sending };
}

const CloseGlyph = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;

/**
 * 브리핑 머리의 첨부 글리프 — 파일 픽커 입구. 이름은 aria-label 에, 형식·크기 안내는 hover·focus 로 여닫는 말풍선에 싣는다
 * 말풍선은 문서 끝으로 포털해 패널의 클리핑·스태킹과 분리한다.
 */
export function AttachButton({ objective, t, upload, sending }: {
  readonly objective: Objective;
  readonly t: T;
  readonly upload: (files: readonly File[]) => Promise<void>;
  readonly sending: number;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ readonly top: number; readonly right: number } | null>(null);
  const full = (objective.attachments?.length ?? 0) >= MAX_COUNT;
  const label = t("objectives.att.addAria");
  useLayoutEffect(() => {
    if (!open) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const area = getConsoleAreaRect();
    const portalTarget = getConsoleAreaPopupRoot() ?? document.body;
    const origin = getFixedOrigin(portalTarget);
    setAnchor({ top: rect.bottom + 6 - origin.y, right: Math.max(8, area.right - rect.right) });
  }, [open]);
  return (
    <span className="objectives-att-slot" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button ref={buttonRef} type="button" className="objectives-att-add" aria-label={label} aria-describedby={open && anchor !== null ? tipId : undefined} disabled={sending > 0 || full}
        onClick={() => { setOpen(false); inputRef.current?.click(); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
        {sending > 0 ? <i className="objectives-att-spin" aria-hidden="true" /> : <AttachImageIcon />}
      </button>
      <input ref={inputRef} type="file" accept={ACCEPT} multiple hidden onChange={(event) => { const files = imageFiles(event.target.files); event.target.value = ""; if (files.length) void upload(files); }} />
      <PopupPortal open={open && anchor !== null} mode="passive">
        <span className="objectives-att-tip" role="tooltip" id={tipId} style={anchor ? { top: anchor.top, right: anchor.right } : undefined}>
          <b>{label}</b>
          {full ? t("objectives.att.errCount") : t("objectives.att.hint")}
        </span>
      </PopupPortal>
    </span>
  );
}

/** 끌어놓는 동안 브리핑 구획 위에 겹치는 판 — 자리를 밀지 않는다. */
export function AttachmentDropVeil({ t }: { readonly t: T }) {
  return <div className="objectives-att-drop" aria-hidden="true"><span><AttachImageIcon />{t("objectives.att.drop")}</span></div>;
}

export function NoteAttachments({ objective, t, touchable, error, sending, onRemove }: {
  readonly objective: Objective;
  readonly t: T;
  readonly touchable: boolean;
  readonly error: string | null;
  readonly sending: number;
  readonly onRemove: (attachment: ObjectiveAttachment) => void;
}) {
  // 크게 보기는 결과물 창의 「브리핑」 모드가 맡는다. 썸네일 단추가 창을 연 주인이어서 닫으면 그 썸네일로 초점이 돌아간다.
  const activeServer = useOptionalActiveServerStore();
  const thumbRefs = useRef(new Map<string, HTMLButtonElement>());
  const attachments = objective.attachments ?? [];
  const label = (attachment: ObjectiveAttachment) => t("objectives.att.label", { n: attachment.n });
  if (attachments.length === 0 && sending === 0 && !error) return null;
  return (
    <div className="objectives-att">
      {attachments.length > 0 || sending > 0 ? (
        <div className="objectives-att-strip">
          {attachments.map((attachment) => (
            <div key={attachment.id} className="objectives-att-thumb">
              <button type="button" className="objectives-att-open" aria-label={t("objectives.att.open", { label: label(attachment), name: attachment.name })} title={`${label(attachment)} · ${attachment.name}`} ref={(node) => { if (node) thumbRefs.current.set(attachment.id, node); else thumbRefs.current.delete(attachment.id); }} onClick={() => openAttachmentViewer(objective.id, attachment.id, thumbRefs.current.get(attachment.id) ?? null)}>
                <img src={resolveAttachmentImageSrc(objective.id, attachment.id, activeServer)} alt="" loading="lazy" draggable={false} />
              </button>
              <span className="objectives-att-n" aria-hidden="true">{attachment.n}</span>
              {touchable ? <button type="button" className="objectives-att-x" aria-label={t("objectives.att.remove", { label: label(attachment) })} title={t("objectives.att.remove", { label: label(attachment) })} onClick={() => onRemove(attachment)}><CloseGlyph /></button> : null}
            </div>
          ))}
          {Array.from({ length: sending }, (_, index) => (
            <div key={`sending-${index}`} className="objectives-att-thumb is-sending">
              <span className="objectives-att-open" role="status" aria-label={t("objectives.att.sending")}><i className="objectives-att-spin" aria-hidden="true" /></span>
            </div>
          ))}
        </div>
      ) : null}
      {error ? <div className="objectives-att-err" role="alert">{error}</div> : null}
    </div>
  );
}
