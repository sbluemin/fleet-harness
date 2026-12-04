import { getConsoleAreaRect } from "@fleet-console/ui/console-area";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { useEffect, useMemo, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import type { WorldActorSpec, WorldScreenLabel } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playCompanionCall, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  addCompanionActorId,
  closeActorInteraction,
  openActorDialogue,
  openActorPanel,
  openAdmiralCustomizer,
  removeCompanionActorId,
  requestActorEmote,
  requestApproachActor,
  triggerWorldChoreography,
  useWorldStore,
} from "../world-store.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

interface RadialAction {
  readonly id: string;
  readonly icon: WorldIconName;
  readonly iconTone: WorldIconTone;
  readonly label: string;
  readonly tone?: "primary" | "default";
  readonly run: () => void;
}

const ROLE_LABEL_KEY: Record<WorldActorSpec["role"], TheWorldMessageKey> = {
  commodore: "theWorld.role.commodore",
  commander: "theWorld.role.commander",
  member: "theWorld.role.member",
};

const STATE_LABEL_KEY: Record<WorldActorSpec["state"], TheWorldMessageKey> = {
  idle: "theWorld.state.idle",
  fresh: "theWorld.state.fresh",
  unseen: "theWorld.state.unseen",
  running: "theWorld.state.running",
  awaiting: "theWorld.state.awaiting",
  decision: "theWorld.state.decision",
  review: "theWorld.state.review",
  done: "theWorld.state.done",
  ended: "theWorld.state.ended",
  error: "theWorld.state.error",
};

/**
 * 심즈 / MMORPG 스타일 캐릭터 중심 방사형 상호작용 메뉴.
 *
 * 모든 항목이 2D 콘솔로 이탈하지 않고 더 월드 내부의 게임 창(대화·목표 보드·상태/정보·설정·감정표현)으로 이어지며,
 * 마우스 클릭뿐 아니라 숫자키(`1`–`6`), 방향키/Tab + `Enter`로 즉시 선택할 수 있다.
 */
export function WorldRadialMenu({
  actor,
  anchorLabel,
  isNear,
  deps,
  onStatusBanner,
  onOpenGiftTab,
}: {
  readonly actor: WorldActorSpec;
  readonly anchorLabel: WorldScreenLabel | null;
  readonly isNear: boolean;
  readonly deps: TheWorldClientDeps;
  readonly onStatusBanner: (msg: string) => void;
  readonly onOpenGiftTab?: ((commodoreId: string) => void) | undefined;
}) {
  const t = getWorldT(deps.commodore.language());
  const store = useWorldStore();
  const isCompanion = store.companionActorIds.includes(actor.id);
  const [activeIndex, setActiveIndex] = useState(0);

  const actions = useMemo<readonly RadialAction[]>(() => {
    const approachAction: RadialAction = {
      id: "approach",
      icon: "approach",
      iconTone: "teal",
      label: t("theWorld.radial.approach"),
      run: () => {
        requestApproachActor(actor.id);
        onStatusBanner(t("theWorld.radial.approachToast", { name: actor.name }));
      },
    };

    if (actor.role === "commodore") {
      return [
        {
          id: "talk",
          icon: "chat",
          iconTone: "amber",
          label: t("theWorld.radial.talk"),
          tone: "primary",
          run: () => openActorDialogue(actor.id),
        },
        {
          id: "companion",
          icon: isCompanion ? "close" : "approach",
          iconTone: isCompanion ? "amber" : "teal",
          label: isCompanion ? t("theWorld.companion.endWalk") : t("theWorld.companion.walkTogether"),
          tone: isCompanion ? "primary" : "default",
          run: () => {
            if (isCompanion) {
              removeCompanionActorId(actor.id);
              playDistrictSelect();
              onStatusBanner(t("theWorld.companion.leftToast", { name: actor.name }));
            } else {
              addCompanionActorId(actor.id);
              playCompanionCall();
              onStatusBanner(t("theWorld.companion.joinedToast", { name: actor.name }));
            }
            closeActorInteraction();
          },
        },
        {
          id: "goals",
          icon: "questMap",
          iconTone: "moss",
          label: t("theWorld.radial.goals"),
          run: () => openActorPanel(actor.id, "goals"),
        },
        {
          id: "info",
          icon: "inspect",
          iconTone: "cerulean",
          label: t("theWorld.radial.profile"),
          run: () => openActorPanel(actor.id, "info"),
        },
        {
          id: "settings",
          icon: "settings",
          iconTone: "indigo",
          label: t("theWorld.radial.settings"),
          run: () => openActorPanel(actor.id, "settings"),
        },
        ...(actor.commodoreId
          ? [
              {
                id: "gift",
                icon: "gift" as const,
                iconTone: "rose" as const,
                label: t("theWorld.radial.gift"),
                run: () => {
                  const targetCommodoreId = actor.commodoreId!;
                  playDistrictSelect();
                  if (onOpenGiftTab) {
                    onOpenGiftTab(targetCommodoreId);
                  } else {
                    openAdmiralCustomizer({ tab: "gifts", focusCommodoreId: targetCommodoreId });
                  }
                },
              },
            ]
          : []),
        isNear
          ? {
            id: "greet",
            icon: "greet",
            iconTone: "rose",
            label: t("theWorld.radial.greet"),
            run: () => {
              requestActorEmote(actor.id, "greet");
              closeActorInteraction();
              onStatusBanner(t("theWorld.radial.greetToast", { name: actor.name }));
            },
          }
          : approachAction,
      ];
    }

    if (actor.role === "commander") {
      return [
        {
          id: "talk",
          icon: "chat",
          iconTone: "amber",
          label: t("theWorld.radial.talk"),
          tone: "primary",
          run: () => openActorDialogue(actor.id),
        },
        {
          id: "goals",
          icon: "questMap",
          iconTone: "moss",
          label: t("theWorld.radial.goals"),
          run: () => openActorPanel(actor.id, "goals", actor.rootObjectiveId ?? actor.objectiveId),
        },
        {
          id: "crew",
          icon: "crew",
          iconTone: "cerulean",
          label: t("theWorld.radial.crew"),
          run: () => openActorPanel(actor.id, "info", actor.rootObjectiveId ?? actor.objectiveId),
        },
        {
          id: "rally",
          icon: "rally",
          iconTone: "amber",
          label: t("theWorld.radial.rally"),
          run: () => {
            triggerWorldChoreography("delegate", actor.zoneId);
            closeActorInteraction();
            onStatusBanner(t("theWorld.radial.rallyToast", { name: actor.name }));
          },
        },
        isNear
          ? {
            id: "cheer",
            icon: "cheer",
            iconTone: "rose",
            label: t("theWorld.radial.cheer"),
            run: () => {
              requestActorEmote(actor.id, "cheer");
              closeActorInteraction();
              onStatusBanner(t("theWorld.radial.cheerToast", { name: actor.name }));
            },
          }
          : approachAction,
      ];
    }

    return [
      {
        id: "talk",
        icon: "chat",
        iconTone: "amber",
        label: t("theWorld.radial.talk"),
        tone: "primary",
        run: () => openActorDialogue(actor.id),
      },
      {
        id: "crew",
        icon: "inspect",
        iconTone: "cerulean",
        label: t("theWorld.radial.crew"),
        run: () => openActorPanel(actor.id, "info", actor.rootObjectiveId ?? actor.objectiveId),
      },
      {
        id: "goals",
        icon: "questMap",
        iconTone: "moss",
        label: t("theWorld.radial.goals"),
        run: () => openActorPanel(actor.id, "goals", actor.rootObjectiveId ?? actor.objectiveId),
      },
      isNear
        ? {
          id: "highfive",
          icon: "highfive",
          iconTone: "rose",
          label: t("theWorld.radial.highfive"),
          run: () => {
            requestActorEmote(actor.id, "highfive");
            closeActorInteraction();
            onStatusBanner(t("theWorld.radial.highfiveToast", { name: actor.name }));
          },
        }
        : approachAction,
    ];
  }, [actor, isCompanion, isNear, onOpenGiftTab, onStatusBanner, t]);

  useEffect(() => {
    setActiveIndex(0);
  }, [actor.id]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: rootRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && event?.target !== backdropRef.current) return;
      closeActorInteraction();
    },
  });

  // 숫자키(1~9) · 방향키 · Tab · Enter 키보드 빠른 선택 (CJK IME 조합 및 수정자 키 조합 차단)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) return;
      }
      if (event.key >= "1" && event.key <= "9") {
        const idx = Number(event.key) - 1;
        const chosen = actions[idx];
        if (chosen) {
          event.preventDefault();
          event.stopPropagation();
          chosen.run();
        }
        return;
      }
      if (event.key === "ArrowRight" || event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % actions.length);
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + actions.length) % actions.length);
        return;
      }
      if (event.key === "Enter" || event.code === "Space") {
        const chosen = actions[activeIndex];
        if (chosen) {
          event.preventDefault();
          event.stopPropagation();
          chosen.run();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [actions, activeIndex]);

  // 스테이지 경계·상단 HUD·하단 도크 밖으로 페탈이 잘리지 않고 캐릭터 본체·얼굴을 가리지 않도록 반경·중심 좌표를 계산
  const stageEl = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".the-world-root") : null;
  const area = getConsoleAreaRect();
  const vw = stageEl?.clientWidth || area.width || 1280;
  const vh = stageEl?.clientHeight || area.height || 800;

  const charRadius = anchorLabel
    ? Math.max(48, Math.min(82, Math.round(anchorLabel.hitRadius * 1.15)))
    : 58;
  const apertureDiameter = Math.max(118, Math.min(164, charRadius * 2));
  const apertureRadius = apertureDiameter * 0.5;

  const baseRx = actions.length >= 7 ? 192 : actions.length >= 6 ? 180 : 164;
  const baseRy = actions.length >= 7 ? 148 : actions.length >= 6 ? 138 : 126;
  const maxFitRx = Math.max(120, vw * 0.5 - 104);
  const maxFitRy = Math.max(108, vh * 0.5 - 110);
  const rx = Math.min(maxFitRx, Math.max(baseRx, apertureRadius + 108));
  const ry = Math.min(maxFitRy, Math.max(baseRy, apertureRadius + 64));

  // 캐릭터 발밑(하단 오프셋)에 이름·상태 필을 배치해 얼굴·몸통을 가리지 않으면서 하단 페탈과도 겹치지 않게 유지
  const pillOffsetY = Math.min(
    Math.round(ry - 34),
    Math.max(Math.round(apertureRadius + 14), Math.round(charRadius * 1.12) + 10),
  );
  const footnoteTop = Math.round(ry + 32);

  const petalHalfW = 94;
  const minX = Math.min(vw * 0.5, rx + petalHalfW);
  const maxX = Math.max(vw * 0.5, vw - rx - petalHalfW);
  const minY = Math.min(vh * 0.5, ry + 72);
  const maxY = Math.max(vh * 0.5, vh - footnoteTop - 56);

  const rawX = anchorLabel ? anchorLabel.hitX : vw * 0.5;
  const rawY = anchorLabel ? anchorLabel.hitY : vh * 0.5;
  const cx = Math.max(minX, Math.min(maxX, rawX));
  const cy = Math.max(minY, Math.min(maxY, rawY));

  const svgHalfW = Math.ceil(rx + 28);
  const svgHalfH = Math.ceil(ry + 28);

  const petalCoords = actions.map((_, index) => {
    const angle = -Math.PI * 0.5 + (index / actions.length) * Math.PI * 2;
    return {
      x: Math.cos(angle) * rx,
      y: Math.sin(angle) * ry,
    };
  });

  return (
    <div
      ref={backdropRef}
      className="the-world-radial-backdrop"
      role="dialog"
      aria-label={t("theWorld.radial.aria", { name: actor.name })}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      <div ref={rootRef} className="the-world-radial-root" style={{ left: `${cx}px`, top: `${cy}px` }}>
        <svg
          className="the-world-radial-svg"
          viewBox={`${-svgHalfW} ${-svgHalfH} ${svgHalfW * 2} ${svgHalfH * 2}`}
          style={{
            left: `${-svgHalfW}px`,
            top: `${-svgHalfH}px`,
            width: `${svgHalfW * 2}px`,
            height: `${svgHalfH * 2}px`,
          }}
          aria-hidden="true"
        >
          <ellipse className="the-world-radial-ring" cx="0" cy="0" rx={rx * 0.72} ry={ry * 0.72} />
          {petalCoords.map((pt, idx) => {
            const petalDist = Math.hypot(pt.x, pt.y) || 1;
            const innerT = Math.min(0.62, (apertureRadius + 6) / petalDist);
            return (
              <line
                key={actions[idx]!.id}
                className={`the-world-radial-spoke${activeIndex === idx ? " is-active" : ""}`}
                x1={pt.x * innerT}
                y1={pt.y * innerT}
                x2={pt.x * 0.78}
                y2={pt.y * 0.78}
              />
            );
          })}
        </svg>

        <button
          type="button"
          className="the-world-radial-aperture"
          data-tone={actor.tone}
          style={{ width: `${apertureDiameter}px`, height: `${apertureDiameter}px` }}
          aria-label={t("theWorld.radial.closeAria")}
          onClick={closeActorInteraction}
        />

        <div className="the-world-radial-hub-pill" style={{ top: `${pillOffsetY}px` }}>
          <MongleAvatar
            base={actor.baseId}
            tone={actor.tone}
            role={actor.role}
            state={actor.state}
            activity={actor.activity}
            size={20}
            label={actor.name}
            decorative
          />
          <span className="the-world-radial-hub-name">{actor.name}</span>
          <span className="the-world-radial-hub-meta">
            {t(ROLE_LABEL_KEY[actor.role])} · {actor.role === "commodore"
              ? formatCommodoreStatusLabel(resolveCommodoreStatusFromActor(actor), deps.commodore.language())
              : t(STATE_LABEL_KEY[actor.state])}
          </span>
        </div>

        {actions.map((action, idx) => {
          const pt = petalCoords[idx]!;
          const isHighlighted = activeIndex === idx;
          return (
            <button
              key={action.id}
              type="button"
              className={`the-world-radial-petal${isHighlighted ? " is-highlighted" : ""}${action.tone === "primary" ? " is-primary" : ""}`}
              style={{
                left: `${pt.x.toFixed(1)}px`,
                top: `${pt.y.toFixed(1)}px`,
                animationDelay: `${idx * 28}ms`,
              }}
              onMouseEnter={() => setActiveIndex(idx)}
              onFocus={() => setActiveIndex(idx)}
              onClick={action.run}
            >
              <span className="the-world-radial-key">{idx + 1}</span>
              <span className={`the-world-radial-icon-badge is-tone-${action.iconTone}`} aria-hidden="true">
                <WorldIcon name={action.icon} size={14} tone={isHighlighted ? "inherit" : action.iconTone} />
              </span>
              <span className="the-world-radial-label">{action.label}</span>
            </button>
          );
        })}

        <div className="the-world-radial-footnote" style={{ top: `${footnoteTop}px` }} aria-hidden="true">
          {t("theWorld.radial.footnote", { count: actions.length })}
        </div>
      </div>
    </div>
  );
}
