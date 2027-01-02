import { resolveEffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import type { StandupCommodoreEntry } from "../../standup/standup-status-adapter.js";
import { useWorldWeatherMode } from "../../world-store.js";

/** 점호와 오늘의 한마디가 함께 쓰는 사령관 얼굴. */
export function StandupFace({ entry, size }: {
  readonly entry: Partial<Pick<StandupCommodoreEntry, "baseId" | "tone" | "avatarState" | "avatarActivity" | "avatarHat">> & Pick<StandupCommodoreEntry, "name">;
  readonly size: number;
}) {
  const weatherMode = useWorldWeatherMode();
  if (entry.baseId === undefined) return <span className="the-world-tone-dot" data-tone={entry.tone ?? "cerulean"} />;
  return (
    <MongleAvatar
      base={entry.baseId}
      tone={entry.tone ?? null}
      role="commodore"
      state={entry.avatarState ?? "idle"}
      activity={entry.avatarActivity ?? null}
      hat={resolveEffectiveCommodoreHat(entry.avatarHat ?? null, weatherMode)}
      size={size}
      label={entry.name}
      hideBadge
      placement="transcript"
      decorative
    />
  );
}
