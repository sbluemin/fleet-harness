import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useCallback, useEffect, useRef, useState } from "react";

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
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

const FLASH_DURATION_MS = 350;
const POLAROID_PREVIEW_MS = 5_500;

const PHOTO_TIME_MODES: readonly {
  readonly id: WorldTimeMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "realtime", key: "theWorld.hud.timeAuto", icon: "clock", tone: "cerulean" },
  { id: "day", key: "theWorld.hud.timeDay", icon: "sun", tone: "amber" },
  { id: "sunset", key: "theWorld.hud.timeSunset", icon: "sunset", tone: "rose" },
  { id: "night", key: "theWorld.hud.timeNight", icon: "moon", tone: "indigo" },
];

const PHOTO_WEATHER_MODES: readonly {
  readonly id: WorldWeatherMode;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "clear", key: "theWorld.weather.clear", icon: "sun", tone: "amber" },
  { id: "sakura", key: "theWorld.weather.sakura", icon: "sakura", tone: "rose" },
  { id: "rain", key: "theWorld.weather.rain", icon: "rain", tone: "cerulean" },
  { id: "snow", key: "theWorld.weather.snow", icon: "snow", tone: "teal" },
];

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
        ctx.fillStyle = "#12151f";
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(img, pad, pad, w, h);

        ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
        ctx.lineWidth = Math.max(1, Math.round(w * 0.0012));
        ctx.strokeRect(pad + 0.5, pad + 0.5, w - 1, h - 1);

        const now = new Date();
        const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
        const midY = pad + h + footerH * 0.54;
        const titleSize = Math.max(14, Math.round(footerH * 0.34));
        const metaSize = Math.max(12, Math.round(footerH * 0.27));

        ctx.textBaseline = "middle";
        ctx.fillStyle = "#f4b942";
        ctx.font = `700 ${titleSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = "left";
        ctx.fillText("FLEET · THE WORLD", pad + 6, midY);

        ctx.fillStyle = "rgba(241, 244, 252, 0.86)";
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
 * 포토 스튜디오 플로팅 셔터 바 (`P`).
 *
 * 포토 모드(`is-photo-mode`)에서 다른 모든 HUD가 숨겨져도 이 컨트롤 바만 노출되며,
 * 단체 카메라 포즈 유도 · 선택형 엽서 프레임 합성 · 셔터 플래시 + PNG 저장/클립보드 복사 · 폴라로이드 프리뷰를 제공한다.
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
  onExit,
  onStatusBanner,
}: WorldPhotoStudioProps) {
  const store = useWorldStore();
  const activeFov = fovProp ?? store.photoFov;
  const activeTime = timeModeProp ?? store.timeMode;
  const activeWeather = weatherModeProp ?? store.weatherMode;
  const t = getWorldT(locale);
  const [flashNonce, setFlashNonce] = useState(0);
  const [flashing, setFlashing] = useState(false);
  const [postcardFrame, setPostcardFrame] = useState(true);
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

  const handleCapture = useCallback(() => {
    triggerShutterFlash();
    void (async () => {
      const finalUrl = await captureFinalImage();
      if (finalUrl) {
        downloadDataUrl(finalUrl);
        showPreview(finalUrl);
      }
      onStatusBanner(t("theWorld.photo.savedToast"));
    })();
  }, [captureFinalImage, downloadDataUrl, onStatusBanner, showPreview, t, triggerShutterFlash]);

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

  return (
    <>
      {flashing ? (
        <div key={flashNonce} className="the-world-photo-flash" aria-hidden="true" />
      ) : null}

      {snapshotPreview ? (
        <div
          className="the-world-polaroid-toast"
          role="status"
          aria-live="polite"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <img
            className="the-world-polaroid-img"
            src={snapshotPreview.dataUrl}
            alt=""
            aria-hidden="true"
          />
          <span className="the-world-polaroid-caption">{t("theWorld.photo.savedToast")}</span>
        </div>
      ) : null}

      {open ? (
        <div
          className="the-world-photo-studio-bar"
          role="toolbar"
          aria-label={t("theWorld.photo.studioAria")}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="the-world-photo-studio-controls">
            <div className="the-world-photo-studio-fov">
              <label className="the-world-photo-studio-control-label" htmlFor="the-world-photo-fov-slider">
                {t("theWorld.photo.fovLabel")}
              </label>
              <input
                id="the-world-photo-fov-slider"
                className="the-world-photo-studio-slider"
                type="range"
                min={MIN_PHOTO_FOV}
                max={MAX_PHOTO_FOV}
                step={1}
                value={activeFov}
                aria-label={t("theWorld.photo.fovSliderAria")}
                onChange={(e) => handleFovInput(Number(e.target.value))}
              />
              <span className="the-world-photo-studio-fov-value">{activeFov}°</span>
              <button
                type="button"
                className="the-world-photo-studio-mini-btn"
                aria-label={t("theWorld.photo.fovResetAria")}
                disabled={activeFov === DEFAULT_PHOTO_FOV}
                onClick={handleFovReset}
              >
                {t("theWorld.photo.fovReset")}
              </button>
            </div>

            <span className="the-world-photo-studio-sep" aria-hidden="true" />

            <div
              className="the-world-photo-studio-group"
              role="group"
              aria-label={t("theWorld.photo.timeGroupAria")}
            >
              {PHOTO_TIME_MODES.map((item) => {
                const active = activeTime === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`the-world-photo-studio-pill${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => handleSelectTime(item.id)}
                  >
                    <WorldIcon name={item.icon} size={12} tone={active ? "amber" : item.tone} />
                    <span>{t(item.key)}</span>
                  </button>
                );
              })}
            </div>

            <span className="the-world-photo-studio-sep" aria-hidden="true" />

            <div
              className="the-world-photo-studio-group"
              role="group"
              aria-label={t("theWorld.photo.weatherGroupAria")}
            >
              {PHOTO_WEATHER_MODES.map((item) => {
                const active = activeWeather === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`the-world-photo-studio-pill${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => handleSelectWeather(item.id)}
                  >
                    <WorldIcon name={item.icon} size={12} tone={active ? "amber" : item.tone} />
                    <span>{t(item.key)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="the-world-photo-studio-actions">
            <button
              type="button"
              className="the-world-photo-studio-btn is-pose"
              onClick={handleGroupPose}
            >
              <WorldIcon name="cheer" size={14} tone="teal" />
              <span>{t("theWorld.photo.groupPose")}</span>
            </button>

            <button
              type="button"
              className={`the-world-photo-studio-btn is-frame${postcardFrame ? " is-active" : ""}`}
              aria-label={t("theWorld.photo.frameAria")}
              aria-pressed={postcardFrame}
              onClick={() => setPostcardFrame((prev) => !prev)}
            >
              <WorldIcon name="sparkle" size={13} tone={postcardFrame ? "amber" : "inherit"} />
              <span>{postcardFrame ? t("theWorld.photo.frameOn") : t("theWorld.photo.frameOff")}</span>
            </button>

            <button
              type="button"
              className="the-world-photo-studio-btn is-snap"
              onClick={handleCapture}
            >
              <WorldIcon name="camera" size={14} tone="inherit" />
              <span>{t("theWorld.photo.snap")}</span>
            </button>

            <button
              type="button"
              className="the-world-photo-studio-btn is-copy"
              aria-label={t("theWorld.photo.copyAria")}
              onClick={handleCopyClipboard}
            >
              <WorldIcon name="mail" size={13} tone="cerulean" />
              <span>{t("theWorld.photo.copyBtn")}</span>
            </button>

            <button
              type="button"
              className="the-world-photo-studio-btn is-exit"
              aria-label={t("theWorld.photoMode.exitAria")}
              onClick={handleExit}
            >
              <WorldIcon name="close" size={13} tone="inherit" />
              <span>{t("theWorld.photo.exit")}</span>
              <kbd className="the-world-keycap">Esc</kbd>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
});
