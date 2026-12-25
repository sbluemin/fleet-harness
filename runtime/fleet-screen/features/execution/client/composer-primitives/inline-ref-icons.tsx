import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useState, type ReactNode } from "react";
import type { ComposerRefIconKey, ComposerRefTone } from "./rich-editor-model.js";

/**
 * 공용 `@`·`/` 덱 및 무장식 인라인 참조 토큰의 16px 아이콘과 시맨틱 톤.
 *
 * 색은 모두 `theme.css` 의 `--composer-ref-*` 토큰(`is-ref-<tone>`)으로만 소비한다.
 */

const REF_TONE_RING: readonly ComposerRefTone[] = [
  "blue",
  "violet",
  "emerald",
  "amber",
  "teal",
  "rose",
  "indigo",
  "red",
];

/** 설치된 플러그인 id 에 대해 테마 대비가 보장된 결정적 시맨틱 톤을 배정한다. */
export function pluginRefTone(pluginId: string): ComposerRefTone {
  let hash = 0;
  for (let i = 0; i < pluginId.length; i += 1) {
    hash = ((hash << 5) - hash + pluginId.charCodeAt(i)) | 0;
  }
  return REF_TONE_RING[Math.abs(hash) % REF_TONE_RING.length]!;
}

/** 몽글·발화자 톤 이름(`--id-*` 8톤)을 컴포저 참조 톤(`--composer-ref-*`)으로 옮긴다. */
export function refToneFromIdentityTone(tone: string | null | undefined, fallback: ComposerRefTone = "indigo"): ComposerRefTone {
  switch (tone) {
    case "amber": return "amber";
    case "teal": return "teal";
    case "indigo": return "indigo";
    case "rose": return "rose";
    case "crimson": return "red";
    case "moss": return "emerald";
    case "cerulean": return "blue";
    case "plum": return "violet";
    default: return fallback;
  }
}

/** 아이콘 자리에 서는 작전 이모지. */
export function RefEmoji({ emoji }: { readonly emoji: string }) {
  return <span className="fc-ref-emoji" aria-hidden="true">{emoji}</span>;
}

export function ComposerRefIcon({ name }: { readonly name: ComposerRefIconKey }) {
  switch (name) {
    case "image":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="5.75" cy="6" r="1.1" fill="currentColor" />
          <path d="M3.25 11.5l3.2-3.2 2.25 2.15 1.9-1.85 2.15 2.9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "quote":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.25 4.25h9.5M3.25 8h6.5M3.25 11.75h7.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "file":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 2.25h5.2L12.5 5.5v8.25a.75.75 0 0 1-.75.75h-7.5a.75.75 0 0 1-.75-.75V3a.75.75 0 0 1 .75-.75Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
          <path d="M9 2.5v3.25h3.25M5.75 8.5h4.5M5.75 11h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      );
    case "folder":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.25 4.5a1.25 1.25 0 0 1 1.25-1.25h3l1.3 1.5h4.7a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-1.25 1.25h-9a1.25 1.25 0 0 1-1.25-1.25V4.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );
    case "plugin":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M6 2.5v3M10 2.5v3M4 5.5h8v2.25a4 4 0 0 1-8 0V5.5ZM8 11.75v2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "spark":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.25 9.4 6.6 13.75 8 9.4 9.4 8 13.75 6.6 9.4 2.25 8 6.6 6.6 8 2.25Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );
    case "person":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.35" />
          <path d="M3.25 13.25a4.75 4.75 0 0 1 9.5 0" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "users":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="6" cy="5.75" r="2.1" stroke="currentColor" strokeWidth="1.3" />
          <path d="M2.25 13a3.75 3.75 0 0 1 7.5 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="11" cy="6.25" r="1.6" stroke="currentColor" strokeWidth="1.25" />
          <path d="M11 9.5c1.55 0 2.75 1.15 2.75 2.75" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        </svg>
      );
    case "target":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="0.8" fill="currentColor" />
        </svg>
      );
    case "terminal":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.25 4.75 6.75 8l-3.5 3.25M8.25 11.25h4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "sliders":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="5.5" cy="4.5" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="10.5" cy="8" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="6.5" cy="11.5" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );
    case "browser":
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <ellipse cx="8" cy="8" rx="2.6" ry="6" />
          <path d="M2 8h12" />
        </svg>
      );
    case "chrome":
      return (
        <svg viewBox="0 0 256 256" fill="none" aria-hidden="true">
          <path d="M128.002654,199.216326 C167.337748,199.216326 199.224237,167.328341 199.224237,127.993248 C199.224237,88.658154 167.337748,56.7701695 128.002654,56.7701695 C88.66756,56.7701695 56.781071,88.658154 56.781071,127.993248 C56.781071,167.328341 88.66756,199.216326 128.002654,199.216326 Z" fill="#FFFFFF" />
          <path d="M35.890016,92.996518 C30.576952,83.7939923 24.3316171,74.1352001 17.1540112,64.0201413 C5.91689083,83.47748 0,105.549915 0,128.020125 C0,150.490334 5.91420317,172.562769 17.1499797,192.020108 C28.3857563,211.477446 44.546676,227.635678 64.0067024,238.86608 C83.4667287,250.096481 105.541852,256.006653 128.010717,256.001571 C139.791711,239.477878 147.790451,227.56439 152.006937,220.261105 C160.105922,206.233028 170.580388,186.149338 183.430335,160.010037 L183.430335,159.995255 C177.81715,169.729972 169.739377,177.814463 160.010037,183.435711 C140.208035,194.876125 115.80601,194.879711 96.0006467,183.445118 C86.2698509,177.826524 78.189991,169.74481 72.5736292,160.012725 C55.1202938,127.463816 42.8924227,105.12508 35.890016,92.996518 Z" fill="#229342" />
          <path d="M128.008029,255.995986 C150.476894,255.999935 172.550674,250.08573 192.009357,238.852641 C211.468039,227.619552 227.626271,211.459977 238.85936,191.999951 C250.091893,172.54016 256.003521,150.466219 256,127.99728 C255.995901,105.528414 250.076323,83.4559788 238.836515,63.9999839 C214.588793,61.6102423 196.693555,60.4153715 185.1508,60.4153715 C172.062912,60.4153715 153.012186,61.6102423 127.998622,63.9999839 L127.985184,64.0093907 C139.221488,64.0040515 150.261129,66.957349 159.993911,72.5722861 C169.727283,78.1881586 177.809087,86.2659308 183.428991,95.9966159 C194.866596,115.80088 194.866084,140.203566 183.427647,160.007349 L128.008029,255.995986 Z" fill="#FBC116" />
          <path d="M128.002654,178.677204 C155.986605,178.677204 178.671827,155.99198 178.671827,128.006687 C178.671827,100.021392 155.986605,77.3375132 128.002654,77.3375132 C100.018703,77.3375132 77.333481,100.022736 77.333481,128.006687 C77.333481,155.990637 100.018703,178.677204 128.002654,178.677204 Z" fill="#1A73E8" />
          <path d="M128.002654,64.0040154 L238.840546,64.0040154 C227.608801,44.543989 211.451913,28.3830694 191.993231,17.1472928 C172.535124,5.9122784 150.461968,-0.0017050572 127.993247,1.42108511e-14 C105.524382,1.42108511e-14 83.4519466,5.9182354 63.9959517,17.1566997 C44.5392458,28.3945112 28.3842362,44.5569363 17.1553551,64.0187975 L72.5749731,160.008693 L72.5897552,160.016756 C61.1454971,140.216334 61.1378125,115.813649 72.5695977,96.0060227 C78.1854702,86.2739938 86.2672739,78.1921901 95.997959,72.5749737 C105.728644,66.9577574 116.768221,63.9999839 128.005342,64.0026715 L128.002654,64.0040154 Z" fill="#E33B2E" />
        </svg>
      );
    case "desktop":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.75" width="11.5" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.35" />
          <path d="M5.5 13.25h5M8 10.75v2.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
  }
}

export function DeckChevronRight() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.75 10.25 8 6 12.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeckChevronLeft() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 3.75 5.75 8 10 12.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeckCheckIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 설치된 플러그인 아이콘 — 실제 icon URL 이 있으면 16px img, 없거나 로드 실패 시 깔끔한 SVG 폴백. */
export function ComposerPluginIcon({ iconUrl, fallback = "plugin" }: { readonly iconUrl?: string | undefined; readonly fallback?: "plugin" | "browser" }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  if (iconUrl && brokenUrl !== iconUrl) {
    return (
      <img
        src={iconUrl}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBrokenUrl(iconUrl)}
      />
    );
  }
  return <ComposerRefIcon name={fallback} />;
}

export interface InlineRefTokenProps {
  readonly objectiveId?: string | undefined;
  readonly label: string;
  readonly tone?: ComposerRefTone;
  readonly icon?: ReactNode;
  /** `icon`이 목표 표시(`ObjectiveIcon`)다 — 이름 앞에 다시 세우지 않는다. */
  readonly objectiveIcon?: boolean;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly onActivate?: () => void;
}

/** 말풍선·정적 본문 속 무장식 인라인 참조 토큰 — @·배경·테두리·× 없이 16px 아이콘 + 색상 이름만 선다. */
export function InlineRefToken({ objectiveId, label, tone = "blue", icon, objectiveIcon = false, title, ariaLabel, onActivate }: InlineRefTokenProps) {
  const className = `fc-inline-ref is-ref-${tone}`;
  const body = (
    <>
      {icon !== undefined ? <span className="fc-inline-ref-icon" aria-hidden={objectiveIcon ? undefined : true}>{icon}</span> : null}
      <span className="fc-inline-ref-label">{objectiveIcon ? null : <SwarmGlyph referenceId={objectiveId} />}{label}</span>
    </>
  );
  if (onActivate) {
    return (
      <button
        type="button"
        className={className}
        title={title ?? label}
        aria-label={ariaLabel ?? label}
        onClick={(event) => {
          event.stopPropagation();
          onActivate();
        }}
      >
        {body}
      </button>
    );
  }
  return (
    <span className={className} title={title ?? label} {...(ariaLabel ? { "aria-label": ariaLabel } : {})}>
      {body}
    </span>
  );
}
