import { useEffect, useRef, useState } from "react";
import { WorldIcon } from "../../surfaces/world-icons.js";
import type { WorldActivityDefinition, WorldActivityOverlayProps } from "../activity-contract.js";
import { relayId, relayStage, type RaceView } from "./relay-race.js";

const name = { ko: "사령관 이어달리기", en: "Commodore relay" };

export const villageRelay: WorldActivityDefinition = {
  id: relayId,
  spots: [{ id: "track", x: 346.8, z: -39, radius: 3.4, icon: "baton", tone: "cerulean", prompt: name }],
  notebook: { name, icon: "baton" },
  createStage: relayStage,
  onInteract: (_, ctx) => ctx.openOverlay(),
  Overlay: RelayPanel,
};

function RelayPanel({ ctx, onClose }: WorldActivityOverlayProps) {
  const en = ctx.locale === "en";
  const [view, update] = useState<RaceView | null>(null);
  const [running, setRunning] = useState(false);
  const send = useRef(ctx.sendEngineCommand);
  useEffect(() => {
    const command = send.current;
    command("gather", update);
    return () => command("leave");
  }, []);
  useEffect(() => {
    if (!running) return;
    const hit = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
      send.current("cheer");
    };
    window.addEventListener("keydown", hit, true);
    return () => window.removeEventListener("keydown", hit, true);
  }, [running]);

  function start(direct: boolean) {
    send.current("start", direct);
    setRunning(true);
  }
  return (
    <div className="the-world-fair is-relay" onPointerDown={e => e.stopPropagation()}>
      <section className="the-world-panel the-world-fair-sheet" role="dialog" aria-label={en ? name.en : name.ko}>
        <header><WorldIcon name="baton" size={16} tone="amber" /><strong>{en ? name.en : name.ko}</strong>
          <button type="button" onClick={onClose} aria-label={en ? "Close" : "닫기"}><WorldIcon name="close" size={15} /></button>
        </header>
        {view && (view.legCount < 2 ? (
          <p>{en ? "We need four resting Commodores." : "쉬는 사령관이 네 명 모이면 출발해요."}</p>
        ) : (
          <>
            {view.names.map((team, i) => <div key={i} className="the-world-fair-lane">
              <b>{i ? en ? "Red" : "홍팀" : en ? "Blue · us" : "청팀 · 우리"}</b>
              <span>{team.map((label, leg) => <span key={leg} className={leg === Math.floor(view.progress[i]!) ? "is-running" : ""}>
                {label}{leg + 1 < team.length ? " › " : ""}</span>)}</span>
              <progress value={view.progress[i]} max={view.legCount} />
            </div>)}
            {view.winner !== null ? (
              <div className="the-world-fair-row">
                <strong>{view.winner === 0 ? en ? "Blue wins!" : "청팀 승리!" : en ? "Red wins!" : "홍팀 승리!"}</strong>
                <button type="button" onClick={() => { setRunning(false); send.current("gather", update); }}>{en ? "Again" : "다시 하기"}</button>
              </div>
            ) : !view.ready ? <p>{en ? "Waiting for a substitute…" : "교대할 사령관을 기다리고 있어요."}</p> : !running ? (
              <div className="the-world-fair-row">
                <button type="button" onClick={() => start(false)}>{en ? "Cheer for blue" : "응원하며 출발"}</button>
                <button type="button" onClick={() => start(true)}>{en ? "Run the first leg" : "첫 주자로 뛰기"}</button>
              </div>
            ) : (
              <button type="button" className="the-world-fair-beat" aria-pressed={view.pulse <= .5}
                onClick={event => {
                  // 대화상자 버튼에 포커스가 남으면 플레이어가 다음 W 입력을 받지 않는다.
                  event.currentTarget.blur();
                  send.current("cheer");
                }}>
                <span style={{ transform: `scale(${1 + (1 - view.pulse) * .55})` }}>●</span>
                {view.direct && view.progress[0]! < 1 ? en ? "Run with W" : "W로 뛰기" : en ? "Cheer" : "응원하기"}
                {en ? " · Tap or Space on blue" : " · 파랄 때 누르기 또는 Space"} · {view.tally}
              </button>
            )}
          </>
        ))}
      </section>
    </div>
  );
}
