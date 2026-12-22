import { useCallback, useEffect, useRef, useState } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { AdmiralAvatar, openAdmiralConversation, useAdmiralExperimentEnabled } from "../../admiral/client/index.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { openSettingsSurface } from "../../settings/client/settings-door.js";
import { requestAdmiralRowHighlight } from "../../settings/client/taskforce-highlight.js";
import type { FeatureCardContentProps, FeatureCardLinkProps } from "./feature-cards.js";
import "./admiral-intro.css";

interface AdmiralIntroCopy {
  readonly eyebrow: string;
  readonly badge: string;
  readonly title: string;
  readonly thoughts: readonly string[];
  readonly nextThoughtHint: string;
  readonly stepGroupAria: string;
  readonly stepAria: (index: number, total: number) => string;
  readonly bodyPre: string;
  readonly bodyEm1: string;
  readonly bodyMid: string;
  readonly bodyEm2: string;
  readonly bodyPost: string;
  readonly linkEnable: string;
  readonly linkOpen: string;
}

const copyKo: AdmiralIntroCopy = {
  eyebrow: "새 기능",
  badge: "실험 기능",
  title: "제독: 한 번 말하면 알맞은 사령관에게 맡기고 끝까지 챙겨요",
  thoughts: [
    "알맞은 사령관을 찾아 일을 나눠 맡겨요",
    "여럿이 필요한 일은 태스크포스로 조율해요",
    "확인 질문과 결정을 한곳에 모아 보여드려요",
    "반복 점검은 루틴으로 알아서 챙겨드려요",
  ],
  nextThoughtHint: "누르면 다음 예시를 볼 수 있어요",
  stepGroupAria: "제독 기능 예시 선택",
  stepAria: (index, total) => `${total}개 예시 중 ${index}번째`,
  bodyPre: "어느 사령관에게 말해야 할지 고민하지 않아도 돼요. 제독에게 요청하면 ",
  bodyEm1: "알맞은 사령관과 태스크포스에 일을 나누고",
  bodyMid: ", 진행 상황과 확인이 필요한 순간을 ",
  bodyEm2: "작전 패널과 자동 보고로 한눈에 정리해 드려요",
  bodyPost: ". 실험 기능이라 기본으로 꺼져 있어요.",
  linkEnable: "설정에서 켜기",
  linkOpen: "제독 열어보기",
};

const copyEn: AdmiralIntroCopy = {
  eyebrow: "New",
  badge: "Experimental",
  title: "Admiral: Ask once — routed to the right Commodore and tracked to completion",
  thoughts: [
    "Routes requests to the right Commodore for you",
    "Coordinates multi-Commodore work in a TaskForce",
    "Gathers questions so you can decide in one place",
    "Runs recurring checks on a schedule as routines",
  ],
  nextThoughtHint: "Click to preview the next example",
  stepGroupAria: "Choose an Admiral capability example",
  stepAria: (index, total) => `Example ${index} of ${total}`,
  bodyPre: "No need to decide which Commodore to message first. Tell Admiral what you need — it ",
  bodyEm1: "delegates to the right Commodores and TaskForces",
  bodyMid: ", and brings ",
  bodyEm2: "progress and pending decisions together in one place",
  bodyPost: ". It is experimental and off by default.",
  linkEnable: "Turn on in Settings",
  linkOpen: "Open Admiral",
};

function admiralIntroCopy(locale: ConsoleLocale): AdmiralIntroCopy {
  return locale === "ko" ? copyKo : copyEn;
}

const INTRO_CYCLE_MS = 3800;
const INTRO_SWAP_MS = 220;

function useIntroReducedMotion(): boolean {
  const [osReduced, setOsReduced] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const lightMotion = useDeviceDisplaySettingsStore().state?.lightMotion === true;

  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const sync = (): void => setOsReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return osReduced || lightMotion;
}

/** 제독(실험 기능) 소개 카드 본문 — 중앙 3D 제독 별 아바타와 순환 생각 말풍선으로 제독의 역할을 친근하게 보여 준다. */
export function AdmiralIntroCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const copy = admiralIntroCopy(useConsoleLocale());
  const reducedMotion = useIntroReducedMotion();
  const [index, setIndex] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [paused, setPaused] = useState(false);
  const swapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const total = copy.thoughts.length;

  useEffect(() => () => {
    if (swapTimerRef.current !== null) clearTimeout(swapTimerRef.current);
  }, []);

  const transitionTo = useCallback((nextIndex: number): void => {
    if (swapTimerRef.current !== null) {
      clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
    if (reducedMotion) {
      setSwapping(false);
      setIndex(nextIndex);
      return;
    }
    setSwapping(true);
    swapTimerRef.current = setTimeout(() => {
      setIndex(nextIndex);
      setSwapping(false);
      swapTimerRef.current = null;
    }, INTRO_SWAP_MS);
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion || paused) {
      setSwapping(false);
      return;
    }
    const interval = setInterval(() => {
      transitionTo((index + 1) % total);
    }, INTRO_CYCLE_MS);
    return () => clearInterval(interval);
  }, [index, paused, reducedMotion, total, transitionTo]);

  const currentThought = copy.thoughts[index % total] ?? copy.thoughts[0]!;

  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        <span className="tfi-chip">{copy.badge}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div
        className="tfi-stage admiral-intro-stage"
        data-testid="admiral-intro-stage"
        data-reduced-motion={reducedMotion ? "true" : "false"}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
      >
        <div className="admiral-intro-thought">
          <button
            type="button"
            className="admiral-intro-bubble"
            data-testid="admiral-intro-thought"
            data-thought-index={index}
            title={copy.nextThoughtHint}
            aria-label={`${currentThought} — ${copy.nextThoughtHint}`}
            onClick={() => transitionTo((index + 1) % total)}
          >
            <span className={`admiral-intro-bubble-text${swapping ? " is-swapping" : ""}`}>
              {currentThought}
            </span>
          </button>
          <span className="admiral-intro-lobe" aria-hidden="true" />
          <span className="admiral-intro-bead" aria-hidden="true" />
        </div>

        <div className="admiral-intro-avatar-slot">
          <span className="admiral-intro-aura" aria-hidden="true" />
          <div className="admiral-intro-avatar-float">
            <AdmiralAvatar
              state="idle"
              size={96}
              decorative
              testId="admiral-intro-avatar"
              className="admiral-intro-avatar"
            />
          </div>
        </div>

        <div className="admiral-intro-steps" role="group" aria-label={copy.stepGroupAria}>
          {copy.thoughts.map((thought, idx) => (
            <button
              key={thought}
              type="button"
              className={`admiral-intro-step${idx === index ? " is-current" : ""}`}
              aria-label={copy.stepAria(idx + 1, total)}
              aria-pressed={idx === index}
              onClick={() => transitionTo(idx)}
            />
          ))}
        </div>
      </div>
      <p className="tfi-body">
        {copy.bodyPre}
        <strong>{copy.bodyEm1}</strong>
        {copy.bodyMid}
        <strong>{copy.bodyEm2}</strong>
        {copy.bodyPost}
      </p>
    </>
  );
}

/** 카드 아래 줄 왼쪽 링크 — 미활성 시 설정 › 실험의 제독 행을 짚어 주고, 이미 켠 상태(다시보기 등)에서는 제독 대화를 바로 연다. */
export function AdmiralIntroLink({ onLeave }: FeatureCardLinkProps): React.JSX.Element {
  const copy = admiralIntroCopy(useConsoleLocale());
  const admiralEnabled = useAdmiralExperimentEnabled();

  const handleClick = (): void => {
    onLeave();
    if (admiralEnabled) {
      openAdmiralConversation();
      return;
    }
    openSettingsSurface("experiments");
    requestAdmiralRowHighlight();
  };

  return (
    <button
      type="button"
      className="tfi-link"
      data-testid="admiral-intro-link"
      data-admiral-enabled={admiralEnabled ? "true" : "false"}
      onClick={handleClick}
    >
      {admiralEnabled ? copy.linkOpen : copy.linkEnable} <span aria-hidden="true">→</span>
    </button>
  );
}
