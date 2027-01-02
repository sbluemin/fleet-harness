import { useEffect, useRef, useState } from "react";
import { getWorldT } from "../../i18n/index.js";
import { PlayCard } from "../../surfaces/acts/play-card.js";
import { KitButton, KitPips } from "../../surfaces/kit/world-kit.js";
import { visitShard } from "./travel.js";
import { pickActivityText, type WorldActivityDefinition, type WorldActivityOverlayProps } from "../activity-contract.js";
import { chapters, nextChapter, STAR_RECORD, trailTitle } from "./chapters.js";
import { finaleCamera, starStage } from "./stage.js";

function Chapter({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const en = ctx.locale === "en";
  const t = getWorldT(ctx.locale);
  const index = chapters.findIndex(page => page.region === session.spotId);
  const page = chapters[index]!;
  const [saved, setSaved] = useState(() => ctx.storage.getRecord(STAR_RECORD) > index);
  const [saving, setSaving] = useState(false);
  const last = index === chapters.length - 1;
  const finale = session.payload === "finale";
  const control = useRef(ctx);
  control.current = ctx;
  useEffect(() => {
    if (!finale) return;
    const host = control.current;
    host.setCameraOverride(finaleCamera);
    host.sendEngineCommand("finale");
    host.playSfx("sparkle");
    return () => {
      host.sendEngineCommand("close");
      host.setCameraOverride(null);
    };
  }, [finale]);

  async function collect() {
    setSaving(true);
    const result = await ctx.storage.mutate({
      recordOps: [{ id: STAR_RECORD, mode: "set", expected: index, value: index + 1 }],
    });
    setSaving(false);
    if (result.applied || ctx.storage.getRecord(STAR_RECORD) > index) {
      setSaved(true);
      ctx.playSfx("chime");
    } else ctx.pushToast({ ko: "별 조각을 저장하지 못했어요.", en: "Could not save this fragment." });
  }

  function onward() {
    if (last) {
      ctx.openOverlay("finale");
      return;
    }
    onClose();
    visitShard(ctx.storage.getRecord(STAR_RECORD));
  }

  const action = finale ? { label: en ? "Return to the observatory" : "천문대로 돌아가기", press: onClose }
    : !saved ? { label: en ? "Pick up the star fragment" : "별 조각 줍기", press: () => void collect() }
    : last ? { label: en ? "Connect the stars" : "별자리 잇기", press: onward }
    : { label: en ? "Follow the clue" : "단서 따라가기", press: onward };
  return (
    <PlayCard locale={ctx.locale} icon="sparkle" name={pickActivityText(trailTitle, ctx.locale)} onClose={onClose}
      line={last && !finale
        ? (en ? "The last fragment hums in tune with the seven in your hands." : "손안의 일곱 조각과 마지막 조각이 같은 소리로 울린다.")
        : pickActivityText(page.story, ctx.locale)}
      action={<KitButton size="lg" tone="pri" disabled={saving} onClick={action.press}>{action.label}</KitButton>}>
      <p className="twk-fx twk-sub twk-acts-pad">
        <KitPips done={index + Number(saved)} total={chapters.length} />
        {en ? "Star fragments" : "별 조각"} {index + Number(saved)}/{chapters.length}
        <span className="twk-sp" />{t(`theWorld.region.${page.region}`)}
      </p>
    </PlayCard>
  );
}

export const starTrailActivity: WorldActivityDefinition = {
  id: "star-trail", notebook: { name: trailTitle, icon: "sparkle" },
  spots: chapters.map(page => ({
    id: page.region, x: page.x, z: page.z, radius: 3.15,
    prompt: { ko: "별 조각", en: "Star fragment" }, icon: "sparkle", tone: "amber",
    isAvailable: ctx => nextChapter(ctx.storage.getRecord(STAR_RECORD)) === page,
  })),
  createStage: starStage,
  onInteract(_spot, ctx) { ctx.openOverlay(); },
  Overlay: Chapter,
};
