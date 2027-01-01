import { useEffect, useRef, useState } from "react";
import { WorldIcon } from "../../surfaces/world-icons.js";
import { getWorldProp } from "../../props/index.js";
import type { WorldActivityDefinition, WorldActivityOverlayProps } from "../activity-contract.js";
import { calendar, FESTIVALS, type Festival } from "./calendar.js";
import { festivalStage, gate } from "./stage.js";
import "./festival.css";

const title = { ko: "계절 축제", en: "Seasonal festivals" };
const texts = {
  lantern: ["풍등에 소원을 적어 보세요", "Write a wish for the lantern", "소원이 하늘에 닿았어요!", "Your wish took flight!"],
  blossoms: ["꽃잎 다섯 장을 모아 화관을 엮어요", "Catch five petals to weave a crown", "꽃비 화관이 완성됐어요!", "Your blossom crown is ready!"],
  sparkler: ["불꽃을 세 번 쏘아 밤하늘을 밝혀요", "Light the sky with three fireworks", "밤하늘이 활짝 피었어요!", "The sky is in bloom!"],
  moon: ["달 아래에서 송편을 빚어요", "Shape songpyeon in the moonlight", "따끈한 송편이 익었어요!", "Fresh rice cakes are ready!"],
  parcel: ["모두 잠들었을 때 선물을 배달해요", "Deliver the presents while everyone sleeps", "아무도 깨우지 않았어요!", "No one woke up!"],
} as const;

function FestivalGame({ ctx, item }: { ctx: WorldActivityOverlayProps["ctx"]; item: Festival }) {
  const en = ctx.locale === "en";
  const [wish, setWish] = useState("");
  const [caught, setCaught] = useState<number[]>([]);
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
      setStep(0);
      return;
    }
    if (id === "lantern") ctx.sendEngineCommand("release");
    if (id === "sparkler") ctx.sendEngineCommand("burst", step);
    ctx.playSfx(id === "sparkler" ? "pop" : "chime");
    setStep(step + 1);
    if (step + 1 === goal) void complete();
  }

  return (
    <>
      <p className="the-world-festival-season">
        {event.active ? (en ? "Festival prize" : "축제 한정") : (en ? "Practice" : "연습")}
        {" · "}{prize.name[en ? "en" : "ko"]}
        {!event.active && next && (en ? " · Starts " + next : " · " + next + "부터")}
      </p>
      <strong>{texts[id][(en ? 1 : 0) + (result === "done" ? 2 : 0)]}</strong>
      {result === "done" ? (
        <button type="button" className="the-world-btn" onClick={() => {
          setStep(0); setCaught([]); setWish(""); setResult(null); busy.current = false;
        }}>{en ? "Play again" : "한 번 더"}</button>
      ) : result === "failed" ? (
        <button type="button" className="the-world-btn" onClick={() => void complete()}>
          {en ? "Retry saving" : "저장 다시 시도"}</button>
      ) : result === "saving" ? null : id === "lantern" ? (
        <form onSubmit={e => { e.preventDefault(); if (wish.trim()) play(); }}>
          <input type="text" value={wish} maxLength={48} aria-label={en ? "Wish" : "소원"}
            onKeyDown={e => { if (e.key !== "Escape") e.stopPropagation(); }}
            onChange={e => setWish(e.target.value)} placeholder={en ? "My wish this year" : "올해 이루고 싶은 일"} />
          <button className="the-world-prop-primary" disabled={!wish.trim()}>{en ? "Release" : "띄우기"}</button>
        </form>
      ) : id === "blossoms" ? (
        <div className="the-world-festival-petals">
          {Array.from({ length: 5 }, (_, i) => (
            <button type="button" key={i} className="the-world-btn" aria-label={(en ? "Petal " : "꽃잎 ") + (i + 1)}
              disabled={caught.includes(i)} onClick={() => { setCaught([...caught, i]); play(); }}>
              <WorldIcon name="leaf" size={20} tone="rose" />
            </button>
          ))}
        </div>
      ) : (
        <div className="the-world-festival-actions">
          {id === "parcel" && <span role="status">{awake ? (en ? "Awake! Wait…" : "깨어 있어요! 잠깐만…") : (en ? "Asleep" : "모두 잠들었어요")}</span>}
          <button type="button" className="the-world-prop-primary" onClick={play}>
            {id === "moon" ? (en ? ["Knead", "Fill with sesame", "Pinch the edges"] : ["반죽하기", "깨소 넣기", "반달 모양 빚기"])[step]
              : id === "parcel" ? (en ? "Deliver" : "살금살금 배달") : (en ? "Launch" : "불꽃 쏘기")}
            {" · "}{step}/{goal}
          </button>
        </div>
      )}
    </>
  );
}

function FestivalOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const item = FESTIVALS.find(f => f.id === session.payload) ?? FESTIVALS[0];
  const en = ctx.locale === "en";
  const control = useRef(ctx);
  control.current = ctx;
  useEffect(() => {
    const host = control.current;
    host.setCameraOverride({ id: "festival", posX: gate.x, posY: 3.3, posZ: gate.z + 8.4,
      lookAtX: gate.x, lookAtY: 2.1, lookAtZ: gate.z, fov: 44 });
    return () => {
      host.sendEngineCommand("preview", null);
      host.setCameraOverride(null);
    };
  }, []);
  useEffect(() => { control.current.sendEngineCommand("preview", item.id); }, [item]);
  return (
    <section className="the-world-festival-panel" role="dialog" aria-label={title[en ? "en" : "ko"]}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <header>
        {FESTIVALS.map(f => (
          <button key={f.id} className="the-world-btn" type="button" aria-pressed={f === item}
            onClick={() => ctx.openOverlay(f.id)}>
            <WorldIcon name={f.icon} tone={f === item ? "amber" : "teal"} size={15} />{en ? f.en : f.ko}
          </button>
        ))}
        <button type="button" className="the-world-btn is-icon-only" aria-label={en ? "Close" : "닫기"} onClick={onClose}>
          <WorldIcon name="close" size={14} />
        </button>
      </header>
      <FestivalGame key={item.id} ctx={ctx} item={item} />
    </section>
  );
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
