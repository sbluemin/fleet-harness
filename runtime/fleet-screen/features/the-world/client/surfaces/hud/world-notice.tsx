import { memo } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import { getWorldT } from "../../i18n/index.js";
import { KitButton } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";
import { ActorFace } from "./actor-face.js";
import "./hud.css";

export interface WorldNoticeAction {
  readonly label: string;
  readonly onSelect: () => void;
}

export interface WorldNoticeItem {
  readonly text: string;
  readonly actor?: WorldActorSpec | null | undefined;
  readonly icon?: WorldIconName | undefined;
  /** 되돌리기나 그곳으로 가기처럼 바로 이어서 할 일. */
  readonly action?: WorldNoticeAction | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

/** 저장 알림과 마을 소식이 함께 쓰는 한 자리. 위쪽 가운데에 한 번에 하나만 선다. */
export const WorldNotice = memo(function WorldNotice({ item, locale }: {
  readonly item: WorldNoticeItem | null;
  readonly locale: ConsoleLocale | undefined;
}) {
  const t = getWorldT(locale);
  return (
    <div className="twk twk-hud-news" role="status" aria-live="polite" aria-label={item ? undefined : t("theWorld.liveEvent.aria")}>
      {item ? (
        <div key={item.text} className={`twk-pop twk-in twk-hud-toast${item.action || item.onDismiss ? " has-action" : ""}`} onPointerDown={(e) => e.stopPropagation()}>
          {item.actor ? <ActorFace actor={item.actor} size={24} /> : <WorldIcon name={item.icon ?? "check"} size={16} />}
          <span>{item.text}</span>
          {item.action ? <KitButton size="sm" tone="soft" onClick={item.action.onSelect}>{item.action.label}</KitButton> : null}
          {item.onDismiss ? <KitButton size="sm" icon="close" label={t("theWorld.liveEvent.dismissAria")} onClick={item.onDismiss} /> : null}
        </div>
      ) : null}
    </div>
  );
});
