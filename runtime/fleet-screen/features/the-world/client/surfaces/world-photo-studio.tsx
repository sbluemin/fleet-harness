import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import { usePhotoAlbum } from "./photo-album.js";
import type { WorldPhotoMission } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { WorldTimeMode, WorldWeatherMode } from "../../shared/world-types.js";
import {
  playCameraShutter,
  playDistrictHover,
  playEmoteSparkle,
  playPhotoShutter,
} from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  clearPhotoSnapshotPreview,
  DEFAULT_PHOTO_FOV,
  MAX_PHOTO_FOV,
  MIN_PHOTO_FOV,
  resetPhotoFov,
  setPhotoFov,
  setPhotoSnapshotPreview,
  setWeatherMode,
  setWorldTimeMode,
  useWorldStore,
  type WorldPhotoSnapshotPreview,
} from "../world-store.js";
import { KitButton, KitSwitch } from "./kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";
import { TIME_MODES, WEATHER_MODES } from "./world-panel-data.js";
import "./books/photo.css";

// 바로 옆의 낮과 같은 해 그림을 쓰지 않는다.
const PHOTO_WEATHER = WEATHER_MODES.map(item => item.id === "clear" ? { ...item, icon: "weather" as const } : item);
const FLASH_DURATION_MS = 350;
const POLAROID_PREVIEW_MS = 5_500;

export interface WorldPhotoStudioProps {
  readonly open: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly snapshotPreview: WorldPhotoSnapshotPreview | null;
  readonly zoneLabel?: string | undefined;
  readonly villageCount?: number | undefined;
  readonly fov?: number | undefined;
  readonly onChangeFov?: ((fov: number) => void) | undefined;
  readonly onResetFov?: (() => void) | undefined;
  readonly timeMode?: WorldTimeMode | undefined;
  readonly onChangeTimeMode?: ((mode: WorldTimeMode) => void) | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly onChangeWeatherMode?: ((mode: WorldWeatherMode) => void) | undefined;
  readonly onGroupPose: () => void;
  readonly onVisitGallery?: () => void;
  readonly missions?: () => readonly WorldPhotoMission[];
  readonly onCapture: () => string | null;
  readonly onExit: () => void;
  readonly onStatusBanner: (msg: string) => void;
}

async function composePostcardDataUrl(
  rawDataUrl: string,
  metaLine: string,
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let out: HTMLCanvasElement | null = null;
      try {
        const w = img.naturalWidth || 1280;
        const h = img.naturalHeight || 720;
        const footerH = Math.max(52, Math.round(h * 0.085));
        const pad = Math.max(12, Math.round(w * 0.014));
        out = document.createElement("canvas");
        out.width = w + pad * 2;
        out.height = h + pad + footerH;
        const ctx = out.getContext("2d");
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        // 화면에서 미리 보이는 흰 틀과 같은 모습으로 담는다.
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(img, pad, pad, w, h);

        const now = new Date();
        const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
        const midY = pad + h + footerH * 0.54;
        const titleSize = Math.max(14, Math.round(footerH * 0.34));
        const metaSize = Math.max(12, Math.round(footerH * 0.27));

        ctx.textBaseline = "middle";
        ctx.fillStyle = "#14233f";
        ctx.font = `700 ${titleSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = "left";
        ctx.fillText("FLEET · THE WORLD", pad + 6, midY);

        ctx.fillStyle = "#4b5c7c";
        ctx.font = `500 ${metaSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = "right";
        ctx.fillText(`${metaLine}  ·  ${dateStr}`, out.width - pad - 6, midY);

        resolve(out.toDataURL("image/png"));
      } catch {
        resolve(rawDataUrl);
      } finally {
        if (out) {
          out.width = 0;
          out.height = 0;
        }
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

function dataUrlToPngBlob(dataUrl: string): Blob | null {
  try {
    const comma = dataUrl.indexOf(",");
    if (comma < 0) return null;
    const header = dataUrl.slice(0, comma);
    const payload = dataUrl.slice(comma + 1);
    const mimeMatch = /^data:([^;,]+)/i.exec(header);
    const mime = mimeMatch?.[1] || "image/png";
    const binary = /;base64$/i.test(header) ? atob(payload) : decodeURIComponent(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/**
 * 사진 찍는 막대 (`P`). 사진 모드에서는 다른 HUD가 모두 숨고 이 막대와 사진첩만 남는다.
 * 찍으면 PNG로 내려받고 사진첩에도 담는다. 복사와 화각 되돌리기는 「더 보기」에 있다.
 */
export const WorldPhotoStudio = memo(function WorldPhotoStudio({
  open,
  locale,
  snapshotPreview,
  zoneLabel,
  villageCount = 0,
  fov: fovProp,
  onChangeFov,
  onResetFov,
  timeMode: timeModeProp,
  onChangeTimeMode,
  weatherMode: weatherModeProp,
  onChangeWeatherMode,
  onGroupPose,
  onCapture,
  missions,
  onVisitGallery,
  onExit,
  onStatusBanner,
}: WorldPhotoStudioProps) {
  const store = useWorldStore();
  const album = usePhotoAlbum(open, locale === "en", onVisitGallery);
  const activeFov = fovProp ?? store.photoFov;
  const activeTime = timeModeProp ?? store.timeMode;
  const activeWeather = weatherModeProp ?? store.weatherMode;
  const t = getWorldT(locale);
  const [flashNonce, setFlashNonce] = useState(0);
  const [flashing, setFlashing] = useState(false);
  const [postcardFrame, setPostcardFrame] = useState(true);
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  usePopupDismiss({ open: open && more, surfaceRef: moreRef, anchorRefs: [moreButtonRef], onDismiss: () => setMore(false) });
  const flashTimerRef = useRef<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
  }, []);

  const triggerShutterFlash = useCallback(() => {
    playCameraShutter();
    setFlashing(true);
    setFlashNonce((n) => n + 1);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashing(false);
    }, FLASH_DURATION_MS);
  }, []);

  const showPreview = useCallback((dataUrl: string) => {
    setPhotoSnapshotPreview({ dataUrl, savedAt: Date.now() });
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null;
      clearPhotoSnapshotPreview();
    }, POLAROID_PREVIEW_MS);
  }, []);

  const captureFinalImage = useCallback(async (): Promise<string | null> => {
    const raw = onCapture();
    if (!raw) return null;
    if (!postcardFrame) return raw;
    const meta = t("theWorld.photo.postcardMeta", {
      zone: zoneLabel || t("theWorld.projection.plazaLabel"),
      villages: villageCount,
    });
    return composePostcardDataUrl(raw, meta);
  }, [onCapture, postcardFrame, t, villageCount, zoneLabel]);

  const downloadDataUrl = useCallback((dataUrl: string) => {
    try {
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `the-world-meadow-${stamp}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      // 다운로드 차단 환경에서도 프리뷰 토스트는 유지한다.
    }
  }, []);

  const handleGroupPose = useCallback(() => {
    playEmoteSparkle("cheer");
    onGroupPose();
  }, [onGroupPose]);

  const handleCapture = () => {
    const hits = missions?.() ?? [];
    triggerShutterFlash();
    void (async () => {
      const finalUrl = await captureFinalImage();
      if (finalUrl) {
        downloadDataUrl(finalUrl);
        showPreview(finalUrl);
        if (!album.pending) void album.save(finalUrl, zoneLabel ?? "", hits);
      }
      if (finalUrl) onStatusBanner(t("theWorld.photo.savedToast"));
    })();
  };

  const handleCopyClipboard = useCallback(() => {
    triggerShutterFlash();
    void (async () => {
      const finalUrl = await captureFinalImage();
      if (!finalUrl) return;
      showPreview(finalUrl);
      try {
        const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
        if (navigator.clipboard?.write && ClipboardItemCtor) {
          const blob = dataUrlToPngBlob(finalUrl);
          if (blob) {
            await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
            onStatusBanner(t("theWorld.photo.copiedToast"));
            return;
          }
        }
      } catch {
        // 클립보드 권한 거부/미지원 시 파일 저장으로 자연스럽게 폴백한다.
      }
      downloadDataUrl(finalUrl);
      onStatusBanner(t("theWorld.photo.copyFailedToast"));
    })();
  }, [captureFinalImage, downloadDataUrl, onStatusBanner, showPreview, t, triggerShutterFlash]);

  const handleExit = useCallback(() => {
    playPhotoShutter();
    onExit();
  }, [onExit]);

  const handleFovInput = useCallback((nextFov: number) => {
    if (onChangeFov) onChangeFov(nextFov);
    else setPhotoFov(nextFov);
  }, [onChangeFov]);

  const handleFovReset = useCallback(() => {
    playDistrictHover();
    if (onResetFov) onResetFov();
    else resetPhotoFov();
  }, [onResetFov]);

  const handleSelectTime = useCallback((mode: WorldTimeMode) => {
    playDistrictHover();
    if (onChangeTimeMode) onChangeTimeMode(mode);
    else setWorldTimeMode(mode);
  }, [onChangeTimeMode]);

  const handleSelectWeather = useCallback((mode: WorldWeatherMode) => {
    playDistrictHover();
    if (onChangeWeatherMode) onChangeWeatherMode(mode);
    else setWeatherMode(mode);
  }, [onChangeWeatherMode]);

  if (!open && !flashing && !snapshotPreview) return null;

  const modes = <T extends string>(className: string, label: string, items: readonly { readonly id: T; readonly key: TheWorldMessageKey; readonly icon: WorldIconName }[],
    active: T, onSelect: (mode: T) => void) => (
    <div className={`twk-seg ${className}`} role="group" aria-label={label}>
      {items.map(item => (
        <KitButton key={item.id} icon={item.icon} label={t(item.key)} aria-label={t(item.key)} on={active === item.id} aria-pressed={active === item.id}
          onClick={() => onSelect(item.id)}>
          <span>{t(item.key)}</span>
        </KitButton>
      ))}
    </div>
  );
  const weather = (className: string) =>
    modes(className, t("theWorld.photo.weatherGroupAria"), PHOTO_WEATHER, activeWeather, handleSelectWeather);

  return (
    <>
      {flashing ? (
        <div key={flashNonce} className="twk-books2-flash" aria-hidden="true" />
      ) : null}

      {open && postcardFrame ? <div className="twk-books2-frame" aria-hidden="true" /> : null}

      {snapshotPreview ? (
        <div className="twk twk-books2-print" role="status" aria-live="polite" onPointerDown={(e) => e.stopPropagation()}>
          <img src={snapshotPreview.dataUrl} alt="" aria-hidden="true" />
          <span className="twk-one">{t("theWorld.photo.savedToast")}</span>
        </div>
      ) : null}

      {open && album.panel}
      {open ? (
        <div className="twk twk-books2-photo" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
          {more ? (
            <div ref={moreRef} className="twk-pop twk-in twk-books2-photo-more">
              {weather("is-narrow")}
              <button type="button" className="twk-row" aria-label={t("theWorld.photo.copyAria")} onClick={() => { setMore(false); handleCopyClipboard(); }}>
                <WorldIcon name="scroll" size={16} /><span className="twk-main">{t("theWorld.books2.copyShot")}</span>
              </button>
              <button type="button" className="twk-row" aria-label={t("theWorld.photo.fovResetAria")} disabled={activeFov === DEFAULT_PHOTO_FOV} onClick={handleFovReset}>
                <WorldIcon name="retry" size={16} /><span className="twk-main">{t("theWorld.books2.zoomReset")}</span>
                <span className="twk-dim">{activeFov}°</span>
              </button>
            </div>
          ) : null}
          <div className="twk-bar" role="toolbar" aria-label={t("theWorld.photo.studioAria")}>
            {modes("is-time", t("theWorld.photo.timeGroupAria"), TIME_MODES, activeTime, handleSelectTime)}
            {weather("is-wide")}
            <label className="twk-books2-zoom" title={t("theWorld.books2.zoom")}>
              <WorldIcon name="zoomIn" size={16} />
              <input type="range" min={MIN_PHOTO_FOV} max={MAX_PHOTO_FOV} step={1} value={activeFov}
                aria-label={t("theWorld.photo.fovSliderAria")} onChange={(e) => handleFovInput(Number(e.target.value))} />
            </label>
            <button type="button" className="twk-books2-shutter" title={t("theWorld.books2.shoot")} aria-label={t("theWorld.books2.shoot")}
              disabled={album.busy} onClick={handleCapture} />
            <KitButton icon="rally" label={t("theWorld.books2.lookHere")} aria-label={t("theWorld.books2.lookHere")} onClick={handleGroupPose}>
              <span>{t("theWorld.books2.lookHere")}</span>
            </KitButton>
            <KitSwitch className="twk-btn" on={postcardFrame} title={t("theWorld.books2.frame")} aria-label={t("theWorld.photo.frameAria")} onChange={setPostcardFrame}>
              <span>{t("theWorld.books2.frame")}</span>
            </KitSwitch>
            <KitButton icon="gazette" label={t("theWorld.books2.album")} aria-label={t("theWorld.books2.album")} on={album.visible} aria-expanded={album.visible} onClick={album.toggle}>
              <span>{t("theWorld.books2.album")}</span>{album.count}
            </KitButton>
            <KitButton ref={moreButtonRef} icon="more" label={t("theWorld.books2.more")} on={more} aria-expanded={more} onClick={() => setMore(value => !value)} />
            <KitButton keyHint="Esc" aria-label={t("theWorld.photoMode.exitAria")} onClick={handleExit}>{t("theWorld.books2.exit")}</KitButton>
          </div>
        </div>
      ) : null}
    </>
  );
});
