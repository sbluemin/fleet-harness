import { useEffect, useRef, useState } from "react";
import { getWorldProp } from "../../props/index.js";
import { PlayCard } from "../../surfaces/acts/play-card.js";
import { KitButton, KitField, KitPips, KitSeg } from "../../surfaces/kit/world-kit.js";
import type { WorldActivityDefinition, WorldActivityOverlayProps } from "../activity-contract.js";
import { calendar, FESTIVALS, type Festival } from "./calendar.js";
import { festivalStage, gate } from "./stage.js";
import { Fireworks } from "./fireworks.js";
import { Petals } from "./petals.js";
import "./festival.css";

const title = { ko: "계절 축제", en: "Seasonal festivals" };
const texts = {
  lantern: ["풍등에 소원을 적어 보세요", "Write a wish for the lantern", "소원이 하늘에 닿았어요!", "Your wish took flight!"],
  blossoms: ["꽃잎 다섯 장을 모아 화관을 엮어요", "Catch five petals to weave a crown", "꽃비 화관이 완성됐어요!", "Your blossom crown is ready!"],
  sparkler: ["하늘을 눌러 불꽃을 세 번 쏘세요", "Tap the sky to launch three fireworks", "밤하늘이 활짝 피었어요!", "The sky is in bloom!"],
  moon: ["달 아래에서 송편을 빚어요", "Shape songpyeon in the moonlight", "따끈한 송편이 익었어요!", "Fresh rice cakes are ready!"],
  parcel: ["모두 잠들었을 때 선물을 배달해요", "Deliver the presents while everyone sleeps", "아무도 깨우지 않았어요!", "No one woke up!"],
} as const;

function FestivalGame({ ctx, item, onClose }: {
  ctx: WorldActivityOverlayProps["ctx"]; item: Festival; onClose: () => void;
}) {
  const en = ctx.locale === "en";
  const [wish, setWish] = useState("");
  const [step, setStep] = useState(0);
  const [awake, setAwake] = useState(false);
  const [result, setResult] = useState<"done" | "saving" | "failed" | null>(null);
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const busy = useRef(false);
  const { id } = item;
  const event = calendar(minute * 60_000).find(f => f.id === id)!;
  const next = event.first?.toLocaleDateString(en ? "en" : "ko", { timeZone: "Asia/Seoul", month: "short", day: "numeric" });
  const prize = getWorldProp("festival-" + id)!;
  const goal = id === "lantern" ? 1 : id === "blossoms" ? 5 : 3;
  useEffect(() => {
    const timer = window.setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (id !== "parcel" || result) return;
    const timer = window.setInterval(() => setAwake(prev => !prev), 1_650);
    return () => window.clearInterval(timer);
  }, [id, result]);

  const complete = async () => {
    if (busy.current) return;
    busy.current = true;
    const record = "festival:" + id;
    const active = calendar().some(f => f.id === id && f.active);
    if (active && !ctx.storage.getRecord(record)) {
      setResult("saving");
      const saved = await ctx.storage.mutate({ recordOps: [{ id: record, mode: "max", value: 1 }] });
      if (!saved.applied) {
        busy.current = false;
        setResult("failed");
        return;
      }
    }
    ctx.playSfx("cheer");
    setResult("done");
  };

  function play() {
    if (busy.current || result) return;
    if (id === "parcel" && awake) {
      ctx.playSfx("pop");
      ctx.sendEngineCommand("progress", 0);
      setStep(0);
      return;
    }
    if (id === "lantern") ctx.sendEngineCommand("release");
    if (id === "parcel" || id === "moon") ctx.sendEngineCommand("progress", step + 1);
    ctx.playSfx(id === "sparkler" ? "pop" : "chime");
    setStep(step + 1);
    if (step + 1 === goal) void complete();
  }

  const sky = id === "blossoms" || id === "sparkler";
  const again = () => {
    ctx.sendEngineCommand("progress", 0);
    setStep(0); setWish(""); setResult(null); busy.current = false;
  };
  const action = result === "done" ? <KitButton size="lg" tone="pri" icon="retry" onClick={again}>{en ? "Play again" : "한 번 더"}</KitButton>
    : result === "failed" ? <KitButton size="lg" tone="pri" onClick={() => void complete()}>{en ? "Retry saving" : "저장 다시 시도"}</KitButton>
    : result === "saving" || sky ? null
    : id === "lantern" ? <KitButton type="submit" form="twk-acts-wish" size="lg" tone="pri" disabled={!wish.trim()}>{en ? "Release the lantern" : "풍등 띄우기"}</KitButton>
    : (
      <KitButton size="lg" tone="pri" onClick={play}>
        {id === "moon" ? (en ? ["Knead", "Fill with sesame", "Pinch the edges"] : ["반죽하기", "깨소 넣기", "반달 모양 빚기"])[step]
          : (en ? "Deliver" : "살금살금 배달")}
      </KitButton>
    );
  return (
    <>
      {sky && !(id === "blossoms" && result) ? (
        <div className="the-world-festival" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
          {id === "blossoms" ? <Petals en={en} onCatch={play} /> : <Fireworks en={en} onLaunch={() => {
            if (result === "done") ctx.playSfx("pop");
            else play();
          }} />}
        </div>
      ) : null}
      <PlayCard locale={ctx.locale} icon="gift" name={title[en ? "en" : "ko"]} onClose={onClose} line={texts[id][(en ? 1 : 0) + (result === "done" ? 2 : 0)]} action={action}>
        <KitSeg value={id} label={title[en ? "en" : "ko"]} onChange={next => ctx.openOverlay(next)} options={FESTIVALS.map(f => ({ value: f.id, label: en ? f.en : f.ko }))} />
        {id === "lantern" && !result ? (
          <form id="twk-acts-wish" className="twk-fx twk-acts-pad" onSubmit={e => { e.preventDefault(); if (wish.trim()) play(); }}>
            <KitField icon="note" value={wish} onChange={setWish} maxLength={48} label={en ? "Wish" : "소원"} placeholder={en ? "My wish this year" : "올해 이루고 싶은 일"}
              onKeyDown={e => { if (e.key !== "Escape") e.stopPropagation(); }} />
          </form>
        ) : null}
        {goal > 1 && !result ? (
          <p className="twk-fx twk-acts-pad"><KitPips done={step} total={goal} />
            {id === "parcel" ? <span role="status">{awake ? (en ? "Awake! Wait." : "깨어 있어요! 잠깐만요.") : (en ? "All asleep" : "모두 잠들었어요")}</span> : null}
          </p>
        ) : null}
        <p className="twk-sub twk-acts-pad">
          {event.active ? (en ? `On now. Prize: ${prize.name.en}` : `지금 열려 있어요. 상품은 ${prize.name.ko}`)
            : next ? (en ? `Starts ${next}. Practice until then.` : `${next}부터 열려요. 지금은 연습할 수 있어요.`) : en ? "Practice" : "연습이에요."}
        </p>
      </PlayCard>
    </>
  );
}

function FestivalOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const item = FESTIVALS.find(f => f.id === session.payload) ?? FESTIVALS[0];
  const control = useRef(ctx);
  control.current = ctx;
  useEffect(() => {
    const host = control.current;
    return () => {
      host.sendEngineCommand("preview", null);
      host.setCameraOverride(null);
    };
  }, []);
  useEffect(() => {
    const host = control.current;
    host.sendEngineCommand("preview", item.id);
    // 불꽃은 바다로 시선을 돌려 밤하늘을 넓게 비우고, 나머지는 광장 중앙 길에서 본다.
    const look = item.id === "sparkler"
      ? { posX: gate.x + 12.8, posY: 5.5, posZ: gate.z - 2, lookAtX: gate.x + 37.8, lookAtY: 11.5, lookAtZ: gate.z + 2, fov: 59 }
      : item.id === "moon"
        ? { posX: gate.x - 7, posY: 3.05, posZ: gate.z + 1.35, lookAtX: gate.x + 11, lookAtY: 3.55, lookAtZ: gate.z, fov: 54 }
        : { posX: gate.x - 1.7, posY: 3.8, posZ: gate.z + 11, lookAtX: gate.x - 1.7, lookAtY: 2.12, lookAtZ: gate.z, fov: 54 };
    host.setCameraOverride({ id: "festival", ...look, snapPosition: true });
  }, [item]);
  return <FestivalGame key={item.id} ctx={ctx} item={item} onClose={onClose} />;
}

export const festivalActivity: WorldActivityDefinition = {
  id: "festival",
  notebook: { name: title, icon: "gift" },
  spots: [{ id: "gate", x: gate.x, z: gate.z + 1.65, radius: 4, prompt: title, icon: "gift", tone: "amber" }],
  createStage: festivalStage,
  onInteract(_spot, ctx) {
    const schedule = calendar();
    const selected = schedule.find(f => f.active) ?? schedule.sort((a, b) => Number(a.first) - Number(b.first))[0]!;
    ctx.openOverlay(selected.id);
  },
  Overlay: FestivalOverlay,
};
