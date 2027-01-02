import { useMemo } from "react";

import type { WorldActorSpec, WorldScreenLabel } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playCompanionCall, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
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
import { WorldWheel, type WorldWheelItem } from "./moves/world-wheel.js";

/** 말 걸기 바퀴. 조각은 모두 월드 안의 창으로 이어지고 상대의 몸이 가운데 구멍에 보인다. */
export function WorldRadialMenu({
  actor,
  anchorLabel,
  isNear,
  deps,
  onStatusBanner: _onStatusBanner,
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

  const actions = useMemo<readonly WorldWheelItem[]>(() => {
    const approachAction: WorldWheelItem = {
      id: "approach",
      icon: "compass",
      label: t("theWorld.radial.approach"),
      run: () => {
        requestApproachActor(actor.id);
      },
    };

    if (actor.role === "commodore") {
      return [
        {
          id: "talk",
          icon: "chat",
          label: t("theWorld.radial.talk"),
          run: () => openActorDialogue(actor.id),
        },
        {
          id: "companion",
          icon: isCompanion ? "close" : "approach",
          label: isCompanion ? t("theWorld.companion.endWalk") : t("theWorld.companion.walkTogether"),
          run: () => {
            if (isCompanion) {
              removeCompanionActorId(actor.id);
              playDistrictSelect();
            } else {
              addCompanionActorId(actor.id);
              playCompanionCall();
            }
            closeActorInteraction();
          },
        },
        {
          id: "goals",
          icon: "questMap",
          label: t("theWorld.radial.goals"),
          run: () => openActorPanel(actor.id, "goals"),
        },
        {
          id: "info",
          icon: "inspect",
          label: t("theWorld.radial.profile"),
          run: () => openActorPanel(actor.id, "info"),
        },
        ...(actor.commodoreId
          ? [
              {
                id: "gift",
                icon: "gift" as const,
                label: t("theWorld.radial.gift"),
                run: () => {
                  const targetCommodoreId = actor.commodoreId!;
                  playDistrictSelect();
                  if (onOpenGiftTab) {
                    onOpenGiftTab(targetCommodoreId);
                  } else {
                    openAdmiralCustomizer(`commodore:${targetCommodoreId}`);
                  }
                },
              },
            ]
          : []),
        isNear
          ? {
            id: "greet",
            icon: "greet",
            label: t("theWorld.radial.greet"),
            run: () => {
              requestActorEmote(actor.id, "greet");
              closeActorInteraction();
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
          label: t("theWorld.radial.talk"),
          run: () => openActorDialogue(actor.id),
        },
        {
          id: "goals",
          icon: "questMap",
          label: t("theWorld.radial.goals"),
          run: () => openActorPanel(actor.id, "goals", actor.rootObjectiveId ?? actor.objectiveId),
        },
        {
          id: "crew",
          icon: "crew",
          label: t("theWorld.radial.crew"),
          run: () => openActorPanel(actor.id, "info", actor.rootObjectiveId ?? actor.objectiveId),
        },
        {
          id: "rally",
          icon: "rally",
          label: t("theWorld.radial.rally"),
          run: () => {
            triggerWorldChoreography("delegate", actor.zoneId);
            closeActorInteraction();
          },
        },
        isNear
          ? {
            id: "cheer",
            icon: "cheer",
            label: t("theWorld.radial.cheer"),
            run: () => {
              requestActorEmote(actor.id, "cheer");
              closeActorInteraction();
            },
          }
          : approachAction,
      ];
    }

    return [
      {
        id: "talk",
        icon: "chat",
        label: t("theWorld.radial.talk"),
        run: () => openActorDialogue(actor.id),
      },
      {
        id: "crew",
        icon: "inspect",
        label: t("theWorld.radial.crew"),
        run: () => openActorPanel(actor.id, "info", actor.rootObjectiveId ?? actor.objectiveId),
      },
      {
        id: "goals",
        icon: "questMap",
        label: t("theWorld.radial.goals"),
        run: () => openActorPanel(actor.id, "goals", actor.rootObjectiveId ?? actor.objectiveId),
      },
      isNear
        ? {
          id: "highfive",
          icon: "highfive",
          label: t("theWorld.radial.highfive"),
          run: () => {
            requestActorEmote(actor.id, "highfive");
            closeActorInteraction();
          },
        }
        : approachAction,
    ];
  }, [actor, isCompanion, isNear, onOpenGiftTab, t]);

  return (
    <WorldWheel
      key={actor.id}
      label={t("theWorld.radial.aria", { name: actor.name })}
      closeLabel={t("theWorld.radial.closeAria")}
      name={actor.name}
      items={actions}
      anchor={anchorLabel ? { x: anchorLabel.hitX, y: anchorLabel.hitY, radius: anchorLabel.hitRadius } : null}
      onClose={closeActorInteraction}
      testId="world-radial-menu"
    />
  );
}
