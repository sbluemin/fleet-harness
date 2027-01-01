import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import { AdmiralAvatar, type AdmiralAttentionTone } from "./admiral-avatar.js";
import {
  AdmiralDesktopHoverPicker,
  AdmiralDesktopMenu,
  useAdmiralDesktop,
  useAdmiralDesktopHover,
} from "./admiral-desktop.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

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
}

/**
 * 제독 대화 첫 화면(빈 상태) — 중앙에서 부유하는 3D 제독 아바타와 짧은 인사만 둔다.
 */
export function AdmiralWelcomeHero({
  language,
  starState,
  attentionTone = "warn",
}: AdmiralWelcomeHeroProps) {
  const t = getAdmiralT(language);
  const navigation = useAdmiralNavigation();
  const create = navigation?.createFirstCommodore;
  const reducedMotion = useReducedMotionPreference();
  const avatarRef = useRef<HTMLDivElement | null>(null);
  const admiralDesktop = useAdmiralDesktop();
  const [desktopMenu, setDesktopMenu] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement | null } | null>(null);
  const desktopHover = useAdmiralDesktopHover(admiralDesktop.available, desktopMenu !== null);
  const openDesktopMenu = (event: MouseEvent<HTMLElement>): void => {
    if (!admiralDesktop.available) return;
    event.preventDefault();
    event.stopPropagation();
    desktopHover.close();
    setDesktopMenu({ anchor: new DOMRect(event.clientX, event.clientY, 0, 0), opener: event.currentTarget });
  };

  // 걷히는 순간의 실제 자리(떠 있는 높이 포함)를 잰다. 레이아웃 효과 정리는 노드가 문서에서 빠지기 전에 돈다.
  useLayoutEffect(() => {
    const element = avatarRef.current;
    return () => {
      const rect = element?.getBoundingClientRect();
      avatarHandoff = rect && rect.width > 0 && rect.height > 0 ? { rect, at: performance.now() } : null;
    };
  }, []);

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

  return (
    <section
      className="admiral-welcome"
      data-testid="admiral-welcome"
      data-reduced-motion={reducedMotion ? "true" : "false"}
      aria-labelledby="admiral-welcome-title"
    >
      <div className="admiral-welcome-stage">
        <div
          className="admiral-welcome-avatar-slot"
          {...desktopHover.triggerProps}
          onContextMenu={admiralDesktop.available ? openDesktopMenu : undefined}
        >
          {admiralDesktop.available ? (
            <AdmiralDesktopHoverPicker
              open={desktopHover.open}
              isOut={admiralDesktop.isOut}
              language={language}
              placement="welcome"
              pickerProps={desktopHover.pickerProps}
              onAction={() => {
                desktopHover.close();
                admiralDesktop.toggle(avatarRef.current);
              }}
            />
          ) : null}
          <span className="admiral-welcome-aura" aria-hidden="true" />
          <div
            className="admiral-welcome-avatar-float"
            ref={avatarRef}
            data-out-away={admiralDesktop.away ? "" : undefined}
          >
            {avatar}
          </div>
        </div>
      </div>
      {desktopMenu && admiralDesktop.available ? (
        <AdmiralDesktopMenu
          anchor={desktopMenu.anchor}
          opener={desktopMenu.opener}
          isOut={admiralDesktop.isOut}
          language={language}
          onToggle={() => admiralDesktop.toggle(avatarRef.current)}
          onClose={() => setDesktopMenu(null)}
        />
      ) : null}

      <h2 id="admiral-welcome-title" className="admiral-welcome-title">
        {t("admiral.welcome.title")}
      </h2>
      {create && <button type="button" className="admiral-welcome-create" onClick={create.open}>{create.label}</button>}
    </section>
  );
}
