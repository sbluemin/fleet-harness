import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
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
/** 첫 화면이 걷힌 뒤 이 안에 선 위 아바타만 그 자리에서 올라간다. 다른 길로 늦게 선 아바타가 낡은 자리에서 날아오지 않게 한다. */
const AVATAR_HANDOFF_TTL_MS = 900;

let avatarHandoff: { readonly rect: DOMRectReadOnly; readonly at: number } | null = null;

/**
 * 첫 화면이 걷힐 때 가운데 아바타가 있던 자리를 한 번 넘긴다. 첫 말로 대화가 시작되면 위 아바타가 이 자리에서 오른다.
 * 읽으면 비우므로 대화를 비운 뒤 다시 시작해도 매번 새 자리에서 오른다.
 */
export function takeAdmiralWelcomeAvatarRect(): DOMRectReadOnly | null {
  const handoff = avatarHandoff;
  avatarHandoff = null;
  if (handoff === null || performance.now() - handoff.at > AVATAR_HANDOFF_TTL_MS) return null;
  return handoff.rect;
}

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
  const navigation = useAdmiralNavigation();
  const create = navigation?.createFirstCommodore;
  const reducedMotion = useReducedMotionPreference();
  const [index, setIndex] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [paused, setPaused] = useState(false);
  const avatarRef = useRef<HTMLDivElement | null>(null);

  // 걷히는 순간의 실제 자리(떠 있는 높이 포함)를 잰다. 레이아웃 효과 정리는 노드가 문서에서 빠지기 전에 돈다.
  useLayoutEffect(() => {
    const element = avatarRef.current;
    return () => {
      const rect = element?.getBoundingClientRect();
      avatarHandoff = rect && rect.width > 0 && rect.height > 0 ? { rect, at: performance.now() } : null;
    };
  }, []);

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
  const hint = t("admiral.welcome.thoughtHint");
  const avatar = (
    <AdmiralAvatar
      state={starState}
      attentionTone={attentionTone}
      size={112}
      decorative
      testId="admiral-welcome-avatar"
      className="admiral-welcome-avatar"
    />
  );

  const seat = navigation?.avatarInHeader ? null : avatar;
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
          {/* 말풍선을 모두 세워 두고 투명도로만 바꾼다. 글자를 갈아 끼우면 그때마다 화면을 새로 그린다. */}
          <div className="admiral-thought-stack">
            {ADMIRAL_THOUGHTS.map((thought, at) => {
              const current = at === activeIndex;
              const text = t(thought.textKey);
              return (
                <button
                  key={thought.textKey}
                  type="button"
                  className={`admiral-thought-bubble${current ? " is-current" : ""}${current && swapping ? " is-swapping" : ""}`}
                  data-testid={current ? "admiral-welcome-thought" : undefined}
                  data-thought-index={at}
                  title={hint}
                  aria-label={`${text} — ${hint}`}
                  aria-hidden={current ? undefined : true}
                  tabIndex={current ? undefined : -1}
                  onClick={() => onSelectPrompt(t(thought.promptKey))}
                >
                  <span className="admiral-thought-text">{text}</span>
                  <span className="admiral-thought-text is-blurred" aria-hidden="true">{text}</span>
                </button>
              );
            })}
          </div>
          {seat && <>
            <span className="admiral-thought-lobe" aria-hidden="true" />
            <span className="admiral-thought-bead" aria-hidden="true" />
          </>}
        </div>

        {seat && <div className="admiral-welcome-avatar-slot">
          <span className="admiral-welcome-aura" aria-hidden="true" />
          <div className="admiral-welcome-avatar-float" ref={avatarRef}>
            {seat}
          </div>
        </div>}
      </div>

      <h2 id="admiral-welcome-title" className="admiral-welcome-title">
        {t("admiral.welcome.title")}
      </h2>
      <p className="admiral-welcome-body">
        {t("admiral.welcome.body")}
      </p>
      {create && <button type="button" className="admiral-welcome-create" onClick={create.open}>{create.label}</button>}
    </section>
  );
}
