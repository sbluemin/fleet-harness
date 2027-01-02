import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useState, type RefObject } from "react";

import type { WorldActorSpec } from "../../shared/world-types.js";
import { isRestingWorldMonggle, pickActivityText } from "../activities/activity-contract.js";
import { resolveActorEmotePreset } from "../../../character/motion/actor-presentation-policy.js";
import type { WorldRuntimeHandle } from "../engine/world-runtime.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldProp, WorldWardrobe } from "../props/contract.js";
import { getWorldProp, WORLD_PROP_SETS } from "../props/index.js";
import { matchOutfitTaste, outfitTaste } from "../props/outfit-tastes.js";
import { setWorldReaction } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import "./world-outfit.css";

interface ReactionProps {
  actor: WorldActorSpec;
  pending: string | undefined;
  wardrobe: WorldWardrobe;
  runtime: RefObject<WorldRuntimeHandle | null>;
  locale: ConsoleLocale | undefined;
  focused: boolean;
  reducedMotion: boolean;
}

// 꾸미기 창을 닫아도 대기 중인 선물은 월드에서 처리한다.
export function WorldOutfitReaction({ actor, pending, wardrobe, runtime, locale, focused, reducedMotion }: ReactionProps) {
  const { id, baseId, commodoreId } = actor;
  const resting = isRestingWorldMonggle(actor);
  const outfit = wardrobe.outfits[`commodore:${commodoreId}`];
  const [gift, setGift] = useState<WorldProp>();
  const [failed, setFailed] = useState<string>();
  const item = pending && getWorldProp(pending);
  const ready = resting && item && outfit?.[item.slot] === pending ? item : undefined;

  useEffect(() => {
    if (!pending) setFailed(undefined);
    if (!ready || !commodoreId || failed === pending) return;
    // 작업 종료 직후에도 복귀 비행이 남을 수 있다. 대기 건이 있을 때만 장면을 확인한다.
    let timer: number;
    const checkArrival = () => {
      if (!runtime.current?.isActorSettled(id)) {
        timer = window.setTimeout(checkArrival, 160);
        return;
      }
      // 서버가 현재 대기 건을 소비한 화면에서만 연출한다.
      void setWorldReaction(commodoreId, null, baseId).then(result => {
        if (result.applied) setGift(ready);
        else setFailed(ready.id);
      });
    };
    timer = window.setTimeout(checkArrival, 80);
    return () => window.clearTimeout(timer);
  }, [baseId, commodoreId, failed, id, pending, ready, runtime]);

  const wearing = gift && outfit?.[gift.slot] === gift.id;
  const active = gift && resting && wearing && !pending;
  const taste = outfitTaste(baseId, commodoreId ?? "");
  const favorite = gift && matchOutfitTaste(taste, gift, WORLD_PROP_SETS).favorite;
  const line = pickActivityText(favorite ? taste.favorite : taste.thanks, locale);
  const [first, second] = taste.moves;

  useEffect(() => {
    if (!active || !runtime.current) {
      setGift(undefined);
      return;
    }
    const scene = runtime.current;
    const move = favorite ? first : "greet";
    if (!reducedMotion) scene.playEmote(id, move);
    scene.pushSpeech(id, line);
    const follow = favorite && !reducedMotion ? window.setTimeout(() => {
      scene.playEmote(id, second);
      scene.pushSpeech(id, line);
    }, resolveActorEmotePreset(move).durationSec * 1000) : undefined;
    const end = window.setTimeout(() => setGift(undefined), favorite ? 4200 : 3000);
    return () => {
      window.clearTimeout(follow);
      window.clearTimeout(end);
    };
  }, [active, favorite, first, gift, id, line, reducedMotion, runtime, second]);

  if (!focused) return null;
  if (ready && failed === pending) {
    return (
      <button className="the-world-outfit-retry" type="button" onClick={() => setFailed(undefined)}>
        {getWorldT(locale)("theWorld.collection.failed")}
      </button>
    );
  }
  if (!active) return null;
  return (
    <div className="twk twk-hud-speech the-world-outfit-speech">
      <WorldIcon name={favorite ? "sparkle" : "gift"} size={18} tone={favorite ? "amber" : "teal"} />
      {line}
    </div>
  );
}
