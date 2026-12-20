import { ChevronGlyph } from "@fleet-console/ui/react";
import type { GroupTimelineEntry } from "../../../shared/conversation/types.js";
import { ComposerQuoteList } from "../../composer-primitives/quote-tray.js";
import { composerT } from "../../composer-primitives/messages.js";
import * as React from "react";
import {
  closeUnifiedViewer,
  getUnifiedViewerState,
  openUnifiedViewer,
  resetUnifiedViewer,
} from "../../../../../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";
import { agentChatAttachmentPreviewUrl } from "../api.js";
import { getT } from "../i18n/index.js";
import type { AgentChatAttachment } from "./chat-events.js";

/** 미리보기가 열 수 있는 계약 API 경로 — 목표·사령관·제독·태스크포스 첨부 경로만 허용하고, 검사 뒤 `ServerStore.mediaUrl`로 해석한다. */
const PREVIEW_PREFIXES = ["/api/v1/objectives/attachment/file?", "/api/v1/commodore/attachment?", "/api/v1/admiral/attachment?", "/api/v1/taskforce/image?"] as const;

let chatAttachmentViewerSessionSeq = 0;

function resolvePreviewMediaUrl(path: string, serverStore: ServerStore | null): string {
  return (serverStore ?? getActiveServer())?.mediaUrl(path) ?? path;
}

/**
 * 보낸 이미지 — 말풍선 머리에 컴포저 칩과 같은 문법으로 선다.
 *
 * 브라우저가 쥔 것은 미리보기 좌표뿐이고 호스트 경로는 서버에 남는다. 바이트가 이미 회수됐으면
 * (세션이 닫혔거나 지난 프로세스의 재생이면) 자리만 남긴다 — 첨부가 있었다는 사실은 깨진 이미지
 * 아이콘이 아니라 말로 말한다. `hideLapsed` 를 주면 그 자리 말도 세우지 않는다 — 전언 화면의
 * delegation 처럼 할 수 있는 행동이 없는 곳에서만 쓴다.
 */
export function ChatDispatchAttachments({
  attachments,
  language,
  hideLapsed,
}: {
  readonly attachments: readonly AgentChatAttachment[];
  readonly language: "en" | "ko";
  readonly hideLapsed?: boolean;
}) {
  const activeServer = useOptionalActiveServerStore();
  const t = getT(language);
  const ct = composerT(language);
  // 404는 "없는 첨부"가 아니라 "거둬진 첨부"다 — 같은 자리에 lapsed와 같은 말을 세운다.
  const [lapsed, setLapsed] = React.useState<readonly string[]>([]);
  const live = attachments.flatMap((attachment) => {
    const image = "id" in attachment ? { id: attachment.id, src: agentChatAttachmentPreviewUrl(attachment.id, activeServer) }
      : "preview" in attachment && PREVIEW_PREFIXES.some((prefix) => attachment.preview.url.startsWith(prefix)) && !attachment.preview.url.includes("\\")
        ? { id: attachment.preview.id, src: resolvePreviewMediaUrl(attachment.preview.url, activeServer) } : null;
    return image && !lapsed.includes(image.id) ? [image] : [];
  });
  const references = attachments.filter((attachment) => "reference" in attachment);
  // 인용은 바이트가 없는 글 첨부라 거둬질 일이 없다 — 입력창 칩과 같은 칩으로 선다.
  const quotes = attachments.flatMap((attachment) => ("quote" in attachment ? [attachment.quote] : []));
  const lapsedCount = attachments.length - live.length - references.length - quotes.length;
  const openAt = useImageViewer(live, setLapsed, (i) => t("terminal.chat.attachmentAlt", { index: String(i + 1) }));
  // 숨김 자리에서는 그릴 것이 하나도 없으면 껍질도 세우지 않는다 — 빈 간격이 말풍선에 남지 않게.
  if (hideLapsed && live.length === 0 && references.length === 0 && quotes.length === 0) return null;
  return (
    <div className="agent-chat-dispatch-attachments">
      <ComposerQuoteList quotes={quotes} t={ct} />
      {live.map((attachment, index) => (
        <button
          key={attachment.id}
          type="button"
          className="agent-chat-dispatch-attachment"
          aria-label={t("terminal.chat.attachmentOpen", { index: String(index + 1) })}
          title={t("terminal.chat.attachmentOpen", { index: String(index + 1) })}
          onClick={(event) => { openAt(index, event.currentTarget); }}
        >
          <img
            src={attachment.src}
            alt={t("terminal.chat.attachmentAlt", { index: String(index + 1) })}
            onError={() => setLapsed((current) => (current.includes(attachment.id) ? current : [...current, attachment.id]))}
          />
        </button>
      ))}
      {references.length > 0 ? <span className="agent-chat-dispatch-attachment-lapsed" title={t("terminal.chat.attachmentReferenceHint")}>
        <span className="agent-chat-dispatch-attachment-lapsed-box" aria-hidden="true" />
        {t("terminal.chat.attachmentReference", { count: String(references.length) })}
      </span> : null}
      {!hideLapsed && lapsedCount > 0 ? (
        <span className="agent-chat-dispatch-attachment-lapsed">
          <span className="agent-chat-dispatch-attachment-lapsed-box" aria-hidden="true" />
          {t("terminal.chat.attachmentLapsed", { count: String(lapsedCount) })}
        </span>
      ) : null}
    </div>
  );
}

function useImageViewer(
  live: readonly { id: string; src: string; poster?: string }[],
  setLapsed: React.Dispatch<React.SetStateAction<readonly string[]>>,
  title: (index: number) => string,
) {
  const sessionIdRef = React.useRef<string | null>(null);
  React.useEffect(() => () => {
    const ownedId = sessionIdRef.current;
    if (ownedId !== null && getUnifiedViewerState()?.sourceId === ownedId) {
      resetUnifiedViewer();
    }
  }, []);
  const openAt = (index: number, opener: HTMLButtonElement) => {
    const sourceId = `chat-attachment:${++chatAttachmentViewerSessionSeq}`;
    sessionIdRef.current = sourceId;
    openUnifiedViewer({
      context: "chat-attachment",
      sourceId,
      opener,
      activeIndex: index,
      items: live.map((attachment, i) => ({
        id: attachment.id,
        kind: "image" as const,
        title: title(i),
        src: attachment.src,
        ...(attachment.poster ? { recording: true as const, thumbSrc: attachment.poster } : {}),
        downloadUrl: attachment.src,
        onError: () => {
          setLapsed((current) => (current.includes(attachment.id) ? current : [...current, attachment.id]));
          if (getUnifiedViewerState()?.sourceId === sourceId) {
            closeUnifiedViewer();
          }
        },
      })),
      onClose: () => {
        if (sessionIdRef.current === sourceId) sessionIdRef.current = null;
      },
    });
  };
  return openAt;
}

export function ReadMedia({ entry, language }: {
  readonly entry: Extract<GroupTimelineEntry, { kind: "message" }>;
  readonly language: "en" | "ko";
}) {
  const server = useOptionalActiveServerStore();
  const t = getT(language);
  const [expanded, setExpanded] = React.useState(true);
  const [lapsed, setLapsed] = React.useState<readonly string[]>([]);
  const region = React.useId();
  const strip = React.useRef<HTMLDivElement>(null);
  // 화면에 들어온 줄은 한 번에 불러온다. 칸마다 지연하면 넘기는 도중 가로 길이가 바뀐다.
  const [visible, setVisible] = React.useState(false);
  React.useEffect(() => {
    if (!expanded || !strip.current || visible) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setVisible(true);
    });
    observer.observe(strip.current);
    return () => observer.disconnect();
  }, [expanded, visible]);
  // 이미지가 늦게 로드되거나 대화 폭이 바뀌어도 가려진 쪽만 흐린다.
  React.useLayoutEffect(() => {
    const node = strip.current;
    if (!node || !expanded) return;
    const update = () => {
      node.toggleAttribute("data-fade-start", node.scrollLeft > 1);
      node.toggleAttribute("data-fade-end", node.scrollLeft + node.clientWidth < node.scrollWidth - 1);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(node);
    for (const child of node.children) observer?.observe(child);
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      observer?.disconnect();
      node.removeEventListener("scroll", update);
    };
  }, [entry.readMedia, expanded, lapsed]);
  const items = entry.readMedia ?? [];
  const clips = items.filter((item) => item.recording).length;
  const images = items.length - clips;
  const label = clips && images
    ? t("terminal.chat.readMixed", { images: String(images), clips: String(clips) })
    : clips ? t("terminal.chat.readClips", { count: String(clips) })
    : images === 1 ? t("terminal.chat.readImage") : t("terminal.chat.readImages", { count: String(images) });
  const live = items.filter(({ id }) => !lapsed.includes(id)).map(({ id, recording }) => {
    const path = entry.speaker.kind === "commodore"
      ? `/api/v1/commodore/attachment?${new URLSearchParams({ commodoreId: entry.speaker.commodoreId ?? "", messageId: id, attachmentId: id })}`
      : `/api/v1/agent/sessions/${encodeURIComponent(entry.objectiveId)}/read-image?${new URLSearchParams({ id })}`;
    return { id, src: resolvePreviewMediaUrl(path, server), ...(recording ? { poster: resolvePreviewMediaUrl(path + "&poster=1", server) } : {}) };
  });
  const title = (index: number) => t(live[index]?.poster ? "terminal.chat.clipAlt" : "terminal.chat.readImageAlt", { index: String(index + 1) });
  const openAt = useImageViewer(live, setLapsed, title);
  return (
    <div className="agent-chat-read-images">
      <button type="button" className="agent-chat-read-toggle" aria-expanded={expanded} aria-controls={region} onClick={() => setExpanded(!expanded)}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 5V4a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-1"/>
          <g transform="rotate(-10 8 12)"><rect x="2" y="6" width="12" height="11" rx="2"/><path d="m2 14 4-4 7 7"/><circle cx="10.5" cy="9.5" r=".6"/></g>
        </svg>
        {label}
        <ChevronGlyph direction={expanded ? "down" : "right"} />
      </button>
      <div className="agent-chat-read-track" id={region} hidden={!expanded}>
        <div ref={strip} className="agent-chat-read-strip" onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const target = event.target as HTMLElement;
          const next = event.key === "ArrowLeft" ? target.previousElementSibling : target.nextElementSibling;
          if (next instanceof HTMLButtonElement) {
            event.preventDefault();
            next.focus({ preventScroll: true });
            next.scrollIntoView({ block: "nearest", inline: "center" });
          }
        }}>
          {live.map(({ id, src, poster }, index) => (
            <button type="button" key={id} aria-label={t(poster ? "terminal.chat.openClip" : "terminal.chat.attachmentOpen", { index: String(index + 1) })} onClick={(event) => openAt(index, event.currentTarget)}>
              <img src={poster ?? src} alt={title(index)} loading={visible ? "eager" : "lazy"} decoding="async" onError={() => setLapsed((items) => [...items, id])} />
              {poster ? <svg className="agent-chat-read-play" aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" d="M9 6.8v10.4L18 12z" /></svg> : null}
            </button>
          ))}
          {lapsed.length > 0 ? <span>{t("terminal.chat.attachmentLapsed", { count: String(lapsed.length) })}</span> : null}
        </div>
      </div>
    </div>
  );
}
