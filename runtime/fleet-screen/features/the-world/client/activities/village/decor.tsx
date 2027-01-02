import { useEffect, useRef, useState } from "react";
import { getWorldT } from "../../i18n/index.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
import { WorldPanelSelect } from "../../surfaces/world-panel-controls.js";
import "../../surfaces/books/tray.css";
import { type WorldActivityDefinition, type WorldActivityOverlayProps } from "../activity-contract.js";
import { decorStage } from "./decor-stage.js";
import { capacity, fits, lots, placed, plans, updateLot, type Placed } from "./furniture.js";

export const villageDecor: WorldActivityDefinition = {
  id: "village-decor",
  onInteract: (_, ctx) => ctx.openOverlay(),
  createStage: decorStage,
  Overlay: Decor,
};

function Decor({ ctx, session, onClose }: WorldActivityOverlayProps) {
  const { village, storage, setCameraOverride } = ctx;
  const en = ctx.locale === "en";
  const t = getWorldT(ctx.locale);
  const areas = lots(village?.field.villages ?? [], en);
  const [lotId, setLotId] = useState(() => areas.find(a => a.id === session.spotId)?.id ?? areas.reduce((a, b) =>
    Math.hypot(ctx.playerX - a.x, ctx.playerZ - a.z) < Math.hypot(ctx.playerX - b.x, ctx.playerZ - b.z) ? a : b).id);
  const lot = areas.find(a => a.id === lotId) ?? areas[0]!;
  const [kind, setKind] = useState(0);
  const [turn, setTurn] = useState(0);
  const [note, setNote] = useState("");
  const [taking, setTaking] = useState(false);
  const busy = useRef(false);
  const items = placed(lot, storage);
  const [origin] = useState(() => {
    // 즉시 이동에서는 다음 프레임까지 플레이어 위치가 출발지다.
    const p = session.payload;
    return p && typeof p === "object" && "x" in p && "z" in p && typeof p.x === "number" && typeof p.z === "number"
      ? { x: p.x, z: p.z } : { x: ctx.playerX, z: ctx.playerZ };
  });
  const distance = Math.hypot(lot.x - origin.x, lot.z - origin.z);
  const here = distance < lot.radius + 8;
  const x = lot.id === "village:plaza" && here ? origin.x : lot.x;
  const z = lot.id === "village:plaza" && here ? origin.z : lot.z;
  useEffect(() => {
    if (!here) return;
    const height = Math.min(22, Math.max(13, lot.radius * 1.7));
    setCameraOverride({ id: "village-decor", posX: x, posY: height, posZ: z + height * .62,
      lookAtX: x, lookAtY: 0, lookAtZ: z + 1.6, fov: 53 });
    return () => setCameraOverride(null);
  }, [here, x, z, lot.radius, setCameraOverride]);

  // 땅을 보며 놓는 동안 손이 마우스를 떠나지 않게 R로도 돌린다.
  const turnable = here && !taking;
  useEffect(() => {
    if (!turnable) return;
    const press = (event: KeyboardEvent) => {
      if (event.code !== "KeyR" || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      setTurn(value => (value + 1) % 4);
    };
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, [turnable]);

  async function save(next: Placed[], edit: Placed, refund: boolean) {
    if (busy.current) return;
    busy.current = true;
    try {
      const result = await updateLot(lot, storage, next, [edit], refund);
      if (!result.applied) {
        setNote(result.reason === "item_stack_cap" ? en ? "Make room in your bag." : "가방을 조금 비워 주세요." :
          en ? "Could not save. Try again." : "저장하지 못했어요. 다시 시도해 주세요.");
        return;
      }
      ctx.playSfx(refund ? "pop" : "chime");
      setNote(refund ? en ? "Materials returned." : "재료를 돌려받았어요." : "");
    } finally { busy.current = false; }
  }
  function put(clientX: number, clientY: number) {
    if (!village || !items || !here) return;
    if (taking) {
      const p = village.pick(clientX, clientY);
      if (!p) return;
      const i = items.findIndex(item => Math.hypot(p.x - item.x, p.z - item.z) < plans[item.kind]!.radius + .3);
      if (i >= 0) { setTaking(false); remove(i); }
      return;
    }
    if (items.length >= capacity) return setNote(en ? "Remove a piece to make room." : "먼저 가구 하나를 거둬 주세요.");
    const plan = plans[kind]!;
    if (!storage.getItemCount(plan.item)) return setNote(en ? "Gather materials or open a supply box." : "재료를 줍거나 보급 상자를 열어 보세요.");
    const hit = village.pick(clientX, clientY);
    const p = hit ? { x: lot.x + Math.round((hit.x - lot.x) * 10) / 10,
      z: lot.z + Math.round((hit.z - lot.z) * 10) / 10, kind, turn } : null;
    if (!p || !fits(village.field, lot, p) || Math.hypot(p.x - origin.x, p.z - origin.z) < plan.radius + .7
      || items.some(other => Math.hypot(p.x - other.x, p.z - other.z) < plan.radius + plans[other.kind]!.radius)) {
      return setNote(en ? "Choose open ground inside the village." : "마을 안의 빈 땅을 눌러 주세요.");
    }
    void save([...items, p], p, false);
  }
  function remove(i: number) {
    if (items?.[i]) void save(items.filter((_, j) => j !== i), items[i]!, true);
  }
  const status = note || (taking ? en ? "Pick a piece on the ground or in the list." : "땅이나 목록에서 거둘 가구를 눌러 주세요."
    : here ? en ? "Pick a piece and click open ground." : "가구를 고르고 빈 땅을 누르세요." : "");
  return (
    <div className="twk twk-books2-field" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <button type="button" aria-label={en ? "Place on ground" : "가구를 놓을 땅"} className="twk-books2-ground"
        onClick={e => put(e.clientX, e.clientY)} />
      <section className="twk-pop twk-books2-tray" role="dialog" aria-label={en ? "Village decor" : "마을 꾸미기"}>
        <div className="twk-books2-tray-side">
          <span className="twk-fx">
            <WorldPanelSelect kind="outfit" ariaLabel={t("theWorld.books2.place")} value={lot.id} disabled={false}
              options={areas.map(a => ({ value: a.id, label: a.label }))}
              onChange={id => { setLotId(id); setNote(""); setTaking(false); }} />
            <b>{items?.length ?? 0}/{capacity}</b>
          </span>
          {status && <p role="status" className="twk-sub">{status}</p>}
        </div>
        {!here ? (
          <KitButton tone="pri" onClick={() => {
            const p = village?.field.approach(lot, lot.radius - 1.4);
            if (p) village?.visit(p, lot.label, lot, lot.id);
            else setNote(en ? "No landing spot." : "착지할 곳을 찾지 못했어요.");
          }}>{t("theWorld.books2.goTo", { place: lot.label })}</KitButton>
        ) : taking ? (
          <div className="twk-scroll twk-books2-taken">
            {items?.map((p, i) => (
              <KitButton size="sm" tone="soft" key={i} aria-label={`${i + 1} · ${en ? plans[p.kind]!.en : plans[p.kind]!.ko} · ${en ? "Reclaim" : "거두기"}`}
                onClick={() => { setTaking(false); remove(i); }}>{i + 1} {en ? plans[p.kind]!.en : plans[p.kind]!.ko}</KitButton>
            ))}
          </div>
        ) : (
          <div className="twk-books2-tray-items">
            {plans.map((p, i) => {
              const have = storage.getItemCount(p.item);
              return (
                <button type="button" key={p.model} className="twk-books2-tray-item" aria-pressed={i === kind} onClick={() => { setKind(i); setNote(""); }}>
                  <b>{en ? p.en : p.ko}</b>
                  <span className="twk-sub">{p.material[en ? 1 : 0]}</span>
                  <span className="twk-sub" data-short={!have || undefined}>{t("theWorld.books2.owned", { count: have })}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="twk-books2-tray-acts">
          {taking ? <KitButton onClick={() => setTaking(false)}>{en ? "Back" : "돌아가기"}</KitButton> : here && <>
            <KitButton keyHint="R" onClick={() => setTurn((turn + 1) % 4)}>{t("theWorld.books2.turn")} {["↓", "→", "↑", "←"][turn]}</KitButton>
            <KitButton icon="retry" disabled={!items?.length} onClick={() => remove(items!.length - 1)}>{t("theWorld.collection.undo")}</KitButton>
            <KitButton icon="collapse" disabled={!items?.length} onClick={() => { setTaking(true); setNote(""); }}>{en ? "Reclaim" : "거두기"}</KitButton>
          </>}
          <KitButton keyHint="Esc" onClick={onClose}>{t("theWorld.books2.finish")}</KitButton>
        </div>
      </section>
    </div>
  );
}
