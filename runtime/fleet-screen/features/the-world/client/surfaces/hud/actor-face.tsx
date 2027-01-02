import type { WorldActorSpec } from "../../../shared/world-types.js";
import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import { resolveWorldActorEffectiveHat, useWorldWeatherMode } from "../../world-store.js";

/** HUD 줄과 막대에 서는 사령관 얼굴. 이름은 늘 곁의 글이 말하므로 장식으로 둔다. */
export function ActorFace({ actor, size }: { readonly actor: WorldActorSpec; readonly size: number }) {
  const weather = useWorldWeatherMode();
  return (
    <MongleAvatar
      base={actor.baseId}
      tone={actor.tone}
      role={actor.role}
      state={actor.state}
      activity={actor.activity}
      hat={resolveWorldActorEffectiveHat(actor, weather)}
      size={size}
      label={actor.name}
      decorative
    />
  );
}
