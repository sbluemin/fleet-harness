import { useEffect, useState } from "react";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { AdmiralAvatar, type AdmiralAttentionTone } from "./admiral-avatar.js";
import { getAdmiralT, type AdmiralLanguage, type AdmiralMessageKey } from "./i18n.js";

interface AdmiralThoughtItem {
  readonly textKey: AdmiralMessageKey;
  readonly promptKey: AdmiralMessageKey;
}

const ADMIRAL_THOUGHTS: readonly AdmiralThoughtItem[] = [
  { textKey: "admiral.welcome.thought.1", promptKey: "admiral.welcome.prompt.1" },
  { textKey: "admiral.welcome.thought.2", promptKey: "admiral.welcome.prompt.2" },
  { textKey: "admiral.welcome.thought.3", promptKey: "admiral.welcome.prompt.3" },
  { textKey: "admiral.welcome.thought.4", promptKey: "admiral.welcome.prompt.4" },
  { textKey: "admiral.welcome.thought.5", promptKey: "admiral.welcome.prompt.5" },
];

const THOUGHT_CYCLE_MS = 4200;
const THOUGHT_SWAP_MS = 240;

function useReducedMotionPreference(): boolean {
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

export interface AdmiralWelcomeHeroProps {
  readonly language: AdmiralLanguage;
  readonly starState: AdmiralStarState;
  readonly attentionTone?: AdmiralAttentionTone;
  readonly onSelectPrompt: (prompt: string) => void;
}

/**
 * 제독 대화 첫 화면(빈 상태) — 중앙에서 부유하는 3D 제독 아바타와 위쪽에서 부드럽게 순환하는
 * 생각 말풍선, 친근한 제목과 짧은 설명으로 처음 접하는 사용자에게 제독의 역할을 자연스럽게 안내한다.
 */
export function AdmiralWelcomeHero({
  language,
  starState,
  attentionTone = "warn",
  onSelectPrompt,
}: AdmiralWelcomeHeroProps) {
  const t = getAdmiralT(language);
  const reducedMotion = useReducedMotionPreference();
  const [index, setIndex] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (reducedMotion || paused) {
      setSwapping(false);
      return;
    }
    let swapTimer: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      setSwapping(true);
      swapTimer = setTimeout(() => {
        setIndex((current) => (current + 1) % ADMIRAL_THOUGHTS.length);
        setSwapping(false);
        swapTimer = null;
      }, THOUGHT_SWAP_MS);
    }, THOUGHT_CYCLE_MS);
    return () => {
      clearInterval(interval);
      if (swapTimer !== null) clearTimeout(swapTimer);
    };
  }, [paused, reducedMotion]);

  const activeIndex = reducedMotion ? 0 : index;
  const active = ADMIRAL_THOUGHTS[activeIndex] ?? ADMIRAL_THOUGHTS[0]!;
  const thoughtText = t(active.textKey);
  const promptText = t(active.promptKey);
  const hint = t("admiral.welcome.thoughtHint");

  return (
    <section
      className="admiral-welcome"
      data-testid="admiral-welcome"
      data-reduced-motion={reducedMotion ? "true" : "false"}
      aria-labelledby="admiral-welcome-title"
    >
      <div className="admiral-welcome-stage">
        <div
          className="admiral-thought-wrap"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
        >
          <button
            type="button"
            className="admiral-thought-bubble"
            data-testid="admiral-welcome-thought"
            data-thought-index={activeIndex}
            title={hint}
            aria-label={`${thoughtText} — ${hint}`}
            onClick={() => onSelectPrompt(promptText)}
          >
            <span className={`admiral-thought-text${swapping ? " is-swapping" : ""}`}>
              {thoughtText}
            </span>
          </button>
          <span className="admiral-thought-lobe" aria-hidden="true" />
          <span className="admiral-thought-bead" aria-hidden="true" />
        </div>

        <div className="admiral-welcome-avatar-slot">
          <span className="admiral-welcome-aura" aria-hidden="true" />
          <div className="admiral-welcome-avatar-float">
            <AdmiralAvatar
              state={starState}
              attentionTone={attentionTone}
              size={112}
              decorative
              testId="admiral-welcome-avatar"
              className="admiral-welcome-avatar"
            />
          </div>
        </div>
      </div>

      <h2 id="admiral-welcome-title" className="admiral-welcome-title">
        {t("admiral.welcome.title")}
      </h2>
      <p className="admiral-welcome-body">
        {t("admiral.welcome.body")}
      </p>
    </section>
  );
}
