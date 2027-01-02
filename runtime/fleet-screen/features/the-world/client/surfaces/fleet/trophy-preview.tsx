import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { toggleVideo, VideoControls } from "@fleet-console/ui/video-controls";
import { useZoom, ZoomControls } from "@fleet-console/ui/zoom";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import "@fleet-console/ui/video-controls.css";

import { SwarmGlyph } from "../../../../objectives/client/swarm-glyph.js";
import type { WorldDeliverableEvidenceItem } from "../../../shared/world-types.js";
import type { TheWorldClientDeps } from "../../deps.js";
import { KitButton, KitSeg } from "../kit/world-kit.js";
import type { TrophyTranslate } from "./trophy-copy.js";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 결과물을 월드 안에서 크게 본다. 함대 창 위에 서고, 닫으면 창으로 돌아간다. */
export function TrophyPreview({ item, language, t, render, onClose }: {
  readonly item: WorldDeliverableEvidenceItem;
  readonly language: ConsoleLocale;
  readonly t: TrophyTranslate;
  readonly render: TheWorldClientDeps["renderEvidencePreview"];
  readonly onClose: () => void;
}) {
  /** 왼쪽 목록이 덮은 폭. 떠 있는 층에서도 월드의 보이는 자리 가운데에 선다. */
  const [inset, setInset] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const zoom = useZoom();
  const isVideo = item.mediaType.startsWith("video/");
  const isMedia = item.isImage || isVideo;
  const name = item.label || item.name;

  // 창은 넘치는 것을 자르므로 떠 있는 층에 올린다.
  useLayoutEffect(() => {
    const world = anchorRef.current?.closest(".the-world-root");
    setInset(world ? getComputedStyle(world).getPropertyValue("--world-sidebar-inset").trim() || "0px" : "0px");
  }, []);
  useLayoutEffect(() => {
    if (inset === null) return;
    const before = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    return () => { if (before instanceof HTMLElement) before.focus({ preventScroll: true }); };
  }, [inset]);

  usePopupDismiss({
    open: inset !== null,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && (event?.target !== backdropRef.current || zoom.zoomed)) return;
      onClose();
    },
  });

  const facts = [
    item.commodoreName,
    item.theaterLabel,
    item.objectiveTitle,
    item.label && item.label !== item.name ? item.name : null,
    item.width && item.height ? `${item.width}×${item.height}` : null,
    formatBytes(item.bytes),
  ].filter(Boolean).join(", ");

  return (
    <>
      <span ref={anchorRef} hidden />
      <PopupPortal open={inset !== null} mode="modal" blocking>
        <div
          ref={backdropRef}
          className="twk twk-veil twk-fleet-veil"
          style={{ "--world-sidebar-inset": inset } as CSSProperties}
          data-trophy-preview-modal={item.isImage ? "image" : "markdown"}
          onPointerDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
        >
          <div
            ref={dialogRef}
            className="twk-win is-reading twk-fleet-preview"
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            aria-label={t(item.isImage ? "previewImageDialogAria" : "previewReportDialogAria", { name })}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest("input")) return;
              if (zoom.handleKey(event.key)) { event.preventDefault(); event.stopPropagation(); }
            }}
          >
            <header className="twk-title">
              <div className="twk-main">
                <h2 className="twk-one">{name}</h2>
                <span className="twk-sub twk-fleet-line"><SwarmGlyph mode={item.executionMode} />{facts}</span>
              </div>
              {isMedia ? <ZoomControls zoom={zoom} language={language} className="twk-btn is-sm" /> : render ? (
                <KitSeg
                  label={t("previewModeAria")}
                  value={plain ? "raw" : "formatted"}
                  options={[{ value: "formatted", label: t("previewModeFormatted") }, { value: "raw", label: t("previewModeRaw") }]}
                  onChange={(next) => setPlain(next === "raw")}
                />
              ) : null}
              <KitButton icon="close" label={t("previewCloseAria")} onClick={onClose} />
            </header>
            {isMedia ? (
              <div className="twk-fleet-media">
                <div ref={zoom.stageRef} className="twk-fleet-stage">
                  <div ref={zoom.planeRef} className="twk-fleet-plane">
                    {item.isImage
                      ? <img src={item.mediaUrl} alt={name} draggable={false} />
                      : <video ref={setVideo} src={item.mediaUrl} playsInline aria-label={name} onClick={() => toggleVideo(video)} />}
                  </div>
                </div>
                {item.isImage ? null : <VideoControls video={video} language={language} />}
                {item.note ? <p className="twk-sub">{item.note}</p> : null}
              </div>
            ) : (
              <div className="twk-body twk-scroll twk-fleet-shared">
                {render?.({ objectiveId: item.objectiveId, resultId: item.id, evidenceId: item.evidenceId, fileName: item.name, language, plain }) ?? (
                  <div className="twk-fleet-empty">
                    <p>{t("previewUnavailable")}</p>
                    <a className="twk-btn is-sm is-soft" href={item.mediaUrl} target="_blank" rel="noopener noreferrer">{t("previewOpenRawLink")}</a>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </PopupPortal>
    </>
  );
}
