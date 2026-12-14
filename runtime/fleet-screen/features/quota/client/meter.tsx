import type { Translate } from "@fleet-console/i18n";
import type { QuotaMessageKey } from "./i18n/index.js";

export type MeterSeverity = "normal" | "warning" | "critical";

interface UsageMeterProps {
  readonly t: Translate<QuotaMessageKey>;
  readonly label: string;
  readonly labelTitle?: string;
  readonly percent?: number;
  readonly severity: MeterSeverity;
  readonly note?: string | null;
  readonly projection?: { readonly left: number; readonly width: number } | null;
  readonly projectionTitle?: string;
  readonly elapsedMark?: number | null;
  readonly elapsedTitle?: string;
  /** 한도 창의 초기화 시점 또는 지출 예산의 잔액. */
  readonly caption?: string;
  readonly captionTitle?: string;
}

export function isFinitePercent(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value);
}

/** 표시 전용. 판정과 막대·링의 길이는 반올림 전 수치를 쓴다. */
export function displayPercent(value: number): number {
  return Math.max(0, Math.round(value));
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** Local percentage bands, for spend and quota windows without a gateway verdict. */
export function localPercentSeverity(percent: number): MeterSeverity {
  return percent >= 90 ? "critical" : percent >= 70 ? "warning" : "normal";
}

/**
 * 한도·지출 미터. 한 줄에 라벨과 단일 퍼센트를 세우고 전체 폭 막대 아래에
 * 조기 소진 경고(왼쪽)와 초기화 시점·예산 잔액(오른쪽)을 나란히 둔다.
 * 잔량 퍼센트는 반복 숫자를 줄이기 위해 화면에서 걷고, 호버 툴팁과 접근성 라벨에 남긴다.
 */
export function UsageMeter({
  t, label, labelTitle, percent, severity, note, projection, projectionTitle, elapsedMark, elapsedTitle, caption, captionTitle, captionDanger = false,
}: UsageMeterProps & { readonly captionDanger?: boolean }) {
  const measured = isFinitePercent(percent);
  const used = measured ? displayPercent(percent) : undefined;
  const usedText = used === undefined ? t("quota.meter.usedUnknown") : t("quota.meter.usage", { pct: used });
  const remainingText = used === undefined ? undefined : t("quota.meter.remaining", { pct: clampPercent(100 - used) });
  const valueTitle = remainingText ? `${usedText} · ${remainingText}` : usedText;
  return (
    <div className={`quota-meter quota-meter--${severity}`}>
      <div className="quota-meter__top">
        <span className="quota-meter__label" title={labelTitle ?? label}>{label}</span>
        <strong className="quota-meter__percent" aria-label={usedText} title={valueTitle}>
          {used === undefined ? "–" : `${used}%`}
        </strong>
      </div>
      {measured && (
        <div
          className="quota-meter__bar"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={displayPercent(clampPercent(percent))}
          aria-valuetext={note ? `${usedText} · ${note}` : usedText}
        >
          {projection != null && (
            <span className="quota-meter__projection" title={projectionTitle}
              style={{ left: `${projection.left}%`, width: `${projection.width}%` }} />
          )}
          <span className="quota-meter__fill" style={{ width: `${clampPercent(percent)}%` }} />
          {elapsedMark != null && (
            <span className="quota-meter__elapsed" title={elapsedTitle} style={{ left: `${elapsedMark}%` }} />
          )}
        </div>
      )}
      {(note || caption) && (
        <div className="quota-meter__meta">
          {note && <span className="quota-meter__forecast">{note}</span>}
          {caption && (
            <span
              className={`quota-meter__reset${captionDanger ? " quota-meter__reset--danger" : ""}`}
              title={captionTitle ?? caption}
            >
              {caption}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
