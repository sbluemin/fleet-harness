import { useEffect, useRef, useState } from "react";
import { KitButton, KitProgress } from "../../surfaces/kit/world-kit.js";
import "../../surfaces/books/tray.css";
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
    <div className="twk twk-books2-field is-relay" onPointerDown={e => e.stopPropagation()}>
      <section className="twk-pop twk-books2-relay" role="dialog" aria-label={en ? name.en : name.ko}>
        <header className="twk-fx"><h3 className="twk-sp">{en ? name.en : name.ko}</h3>
          <KitButton icon="close" label={en ? "Close" : "닫기"} onClick={onClose} />
        </header>
        {view && (view.legCount < 2 ? (
          <p>{en ? "We need four resting Commodores." : "쉬는 사령관이 네 명 모이면 출발해요."}</p>
        ) : (
          <>
            {view.names.map((team, i) => <div key={i} className="twk-books2-lane">
              <b>{i ? en ? "Red" : "홍팀" : en ? "Blue, us" : "청팀, 우리"}</b>
              <span className="twk-one twk-sub">{team.map((label, leg) => <span key={leg} className={leg === Math.floor(view.progress[i]!) ? "is-running" : ""}>
                {label}{leg + 1 < team.length ? " › " : ""}</span>)}</span>
              <KitProgress done={view.progress[i]!} total={view.legCount} />
            </div>)}
            {view.winner !== null ? (
              <div className="twk-fx">
                <b className="twk-sp">{view.winner === 0 ? en ? "Blue wins!" : "청팀 승리!" : en ? "Red wins!" : "홍팀 승리!"}</b>
                <KitButton tone="pri" onClick={() => { setRunning(false); send.current("gather", update); }}>{en ? "Again" : "다시 하기"}</KitButton>
              </div>
            ) : !view.ready ? <p>{en ? "Waiting for a substitute…" : "교대할 사령관을 기다리고 있어요."}</p> : !running ? (
              <div className="twk-fx">
                <KitButton tone="soft" onClick={() => start(false)}>{en ? "Cheer for blue" : "응원하며 출발"}</KitButton>
                <KitButton tone="pri" onClick={() => start(true)}>{en ? "Run the first leg" : "첫 주자로 뛰기"}</KitButton>
              </div>
            ) : (
              <KitButton tone={view.pulse <= .5 ? "pri" : "soft"} size="lg" keyHint="Space" aria-pressed={view.pulse <= .5}
                onClick={event => {
                  // 대화상자 버튼에 포커스가 남으면 플레이어가 다음 W 입력을 받지 않는다.
                  event.currentTarget.blur();
                  send.current("cheer");
                }}>
                <span aria-hidden="true" style={{ transform: `scale(${1 + (1 - view.pulse) * .55})` }}>●</span>
                {view.direct && view.progress[0]! < 1 ? en ? "Run with W" : "W로 뛰기" : en ? "Press when it lights up" : "불이 들어올 때 누르기"} {view.tally}
              </KitButton>
            )}
          </>
        ))}
      </section>
    </div>
  );
}
