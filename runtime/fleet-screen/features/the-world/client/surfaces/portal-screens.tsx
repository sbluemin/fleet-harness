import type { ConsoleLocale } from "@fleet-console/i18n";
import type { CSSProperties, Ref } from "react";

import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import type { WorldWeatherMode } from "../../shared/world-types.js";
import { getPortalT, type TheWorldPortalKey } from "../portal-i18n.js";
import { resolveWorldHudSkyPhase, type WorldHudSkyPhase } from "../world-sky-palette.js";
import { setGraphicsQuality, useWorldStore } from "../world-store.js";

/**
 * 더 월드에 드나드는 화면의 하늘과 열지 못했을 때의 안내.
 *
 * 월드 본체보다 먼저 뜨는 작은 묶음이라 색과 모양은 `portal-entry.css`에만 둔다. `world-kit.css`를 끌어오지 않는다.
 */

const CLOUDS = [
  { left: 42, top: 20, width: 340, opacity: 0.9 },
  { left: 86, top: 36, width: 260, opacity: 0.7 },
  { left: 60, top: 76, width: 420, opacity: 0.55 },
] as const;

const STARS = (() => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: 54 }, () => {
    const size = `${(1 + rnd() * 1.4).toFixed(1)}px`;
    return {
      left: `${(rnd() * 100).toFixed(1)}%`,
      top: `${(rnd() * 92).toFixed(1)}%`,
      width: size,
      height: size,
      opacity: (0.25 + rnd() * 0.55).toFixed(2),
    } satisfies CSSProperties;
  });
})();

/** 낮과 노을에는 구름, 밤에는 별. */
export function EntryScenery({ phase, ref }: { readonly phase: WorldHudSkyPhase; readonly ref?: Ref<HTMLDivElement> | undefined }) {
  return (
    <div ref={ref} className="the-world-entry-drift">
      {phase === "night"
        ? STARS.map((star, index) => <i key={index} className="the-world-entry-star" style={star} />)
        : CLOUDS.map((cloud, index) => (
          <i
            key={index}
            className="the-world-entry-cloud"
            style={{ left: `${cloud.left}%`, top: `${cloud.top}%`, width: cloud.width, height: Math.round(cloud.width * 0.26), opacity: cloud.opacity }}
          />
        ))}
    </div>
  );
}

/** 월드를 떠나거나 장면을 다시 만드는 동안 무대를 덮는 하늘. */
export function WorldSkyVeil({ phase, weather }: { readonly phase: WorldHudSkyPhase; readonly weather: WorldWeatherMode }) {
  return (
    <div className="the-world-sky-veil the-world-sky" data-sky-phase={phase} data-weather={weather} aria-hidden="true">
      <EntryScenery phase={phase} />
    </div>
  );
}

export function WorldErrorScreen({ language, title, body, overlay = false, graphics = false, onRetry, onReturn }: {
  readonly language: ConsoleLocale | undefined;
  readonly title: TheWorldPortalKey;
  /** 까닭 한 문장과 할 일 한 문장. */
  readonly body: TheWorldPortalKey;
  /** 이미 열린 월드 위에 뜰 때. */
  readonly overlay?: boolean | undefined;
  /** 그래픽을 낮추면 열릴 수 있는 까닭일 때. */
  readonly graphics?: boolean | undefined;
  readonly onRetry: () => void;
  readonly onReturn: () => void;
}) {
  const t = getPortalT(language);
  const { timeMode, weatherMode, graphicsQuality } = useWorldStore();
  const phase = resolveWorldHudSkyPhase(timeMode);
  return (
    <div
      className={`the-world-fallback-veil the-world-sky${overlay ? " is-overlay" : ""}`}
      data-sky-phase={phase}
      data-weather={weatherMode}
      role="alert"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <EntryScenery phase={phase} />
      <div className="the-world-entry-note is-error">
        <AdmiralAvatar state="idle" size={96} decorative testId="world-error-admiral" />
        <h2>{t(title)}</h2>
        <p>{t(body)}</p>
        <div className="the-world-entry-actions">
          <button type="button" className="the-world-entry-btn is-primary" onClick={onRetry}>{t("stage.retry")}</button>
          {graphics && graphicsQuality !== "eco" ? (
            <button
              type="button"
              className="the-world-entry-btn"
              onClick={() => {
                setGraphicsQuality("eco");
                onRetry();
              }}
            >
              {t("stage.retryEco")}
            </button>
          ) : null}
          <button type="button" className="the-world-entry-btn" onClick={onReturn}>{t("stage.returnConsole")}</button>
        </div>
      </div>
    </div>
  );
}
