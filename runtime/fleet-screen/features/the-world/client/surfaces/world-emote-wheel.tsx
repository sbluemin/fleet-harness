import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useMemo } from "react";

import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { WorldWheel, type WorldWheelAnchor } from "./moves/world-wheel.js";
import type { WorldIconName } from "./world-icons.js";

export type WorldAdmiralEmoteKind = "wave" | "cheer" | "twirl" | "clap" | "stardust" | "sit";

const EMOTES: readonly {
  readonly id: WorldAdmiralEmoteKind;
  readonly labelKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
}[] = [
  { id: "wave", labelKey: "theWorld.emote.wave", icon: "greet" },
  { id: "cheer", labelKey: "theWorld.emote.cheer", icon: "cheer" },
  { id: "twirl", labelKey: "theWorld.emote.twirl", icon: "spin" },
  { id: "clap", labelKey: "theWorld.emote.clap", icon: "highfive" },
  { id: "stardust", labelKey: "theWorld.emote.stardust", icon: "sparkle" },
  { id: "sit", labelKey: "theWorld.emote.sit", icon: "fire" },
];

export interface WorldEmoteWheelProps {
  readonly open: boolean;
  readonly locale: ConsoleLocale | undefined;
  /** 제독이 화면에 선 자리. 바퀴의 빈 가운데로 제독이 보인다. */
  readonly anchor?: WorldWheelAnchor | null | undefined;
  readonly onSelectEmote: (kind: WorldAdmiralEmoteKind) => void;
  readonly onClose: () => void;
}

/** 감정 표현 바퀴(`B`). 말 걸기와 같은 부품이다. */
export const WorldEmoteWheel = memo(function WorldEmoteWheel({ open, locale, anchor, onSelectEmote, onClose }: WorldEmoteWheelProps) {
  const t = getWorldT(locale);
  const items = useMemo(() => EMOTES.map((emote) => ({
    id: emote.id,
    icon: emote.icon,
    label: t(emote.labelKey),
    run: () => {
      onSelectEmote(emote.id);
      onClose();
    },
  })), [onClose, onSelectEmote, t]);
  if (!open) return null;
  return <WorldWheel label={t("theWorld.emote.wheelAria")} closeLabel={t("theWorld.panel.closeAria")} items={items} anchor={anchor} onClose={onClose} testId="world-emote-wheel" />;
});
