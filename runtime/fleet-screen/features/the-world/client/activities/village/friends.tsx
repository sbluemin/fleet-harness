import { useRef, useState } from "react";
import type { Species } from "../../engine/scene/scene-fauna-models.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import type { WorldActivityDefinition, WorldActivityOverlayProps } from "../activity-contract.js";
import { MUSHROOM_SPECIES } from "../mushroom-codex/catalog.js";
import { fairModels, saveError } from "./fair.js";

const pets = {
  sheep: ["양", "Sheep"], rabbit: ["토끼", "Rabbit"], deer: ["사슴", "Deer"],
  goat: ["염소", "Goat"], lizard: ["도마뱀", "Lizard"],
} as const;
const species = Object.keys(pets) as Species[];
const bond = (s: Species) => `friend:${s}`;
const wildflower = "flower:meadow";
const patch = { x: 329, z: -17 };
const food = [{ itemId: wildflower, name: { ko: "들꽃", en: "Wildflower" } }, ...MUSHROOM_SPECIES];

export const animalFriends: WorldActivityDefinition = {
  id: "animal-friends",
  notebook: { name: { ko: "친구에게 줄 들꽃", en: "Flowers for friends" }, icon: "leaf" },
  spots: [{ id: "wildflowers", ...patch, radius: 2.8, icon: "leaf", tone: "moss",
    prompt: { ko: "들꽃 따기", en: "Pick wildflowers" } }],
  getDynamicSpots({ nearbyAnimal: a, storage }) {
    if (!a) return [];
    const name = storage.getNote(bond(a.species));
    return [{ id: name ? `${a.species}:friend` : a.species, x: a.x, z: a.z, radius: 4.5, icon: "leaf", priority: "ambient",
      prompt: { ko: name ?? `${pets[a.species][0]} 먹이 주기`, en: name ?? `Feed ${pets[a.species][1]}` } }];
  },
  onInteract({ spot }, ctx) {
    if (spot.id === "wildflowers") {
      const previous = ctx.storage.getRecord("flower:harvest");
      void ctx.storage.mutate({ itemDeltas: [{ id: wildflower, delta: 3 }],
        recordOps: [{ id: "flower:harvest", mode: "add", value: 1, expected: previous }] }).then(result => {
        if (!result.applied) {
          ctx.pushToast(result.reason === "item_stack_cap" ? { ko: "들꽃을 담을 자리가 부족해요.", en: "Your bag is full." } : saveError);
          return;
        }
        ctx.playSfx("sparkle");
        ctx.pushToast({ ko: "들꽃 +3 · 도구에서 동물 친구를 찾아보세요.", en: "Wildflowers +3 · Find Animal friends in Tools." });
        ctx.sendEngineCommand("picked");
      });
    } else ctx.openOverlay(spot.id.split(":")[0]);
  },
  createStage(ctx) {
    const models = fairModels();
    let planted = false;
    return {
      root: models.root,
      culling: { ...patch, showDistance: 48 },
      update() {
        if (planted || !models.load()) return;
        planted = !!models.add("Wildflowers", patch.x, ctx.getGroundHeight(patch.x, patch.z), patch.z);
      },
      onCommand(id) {
        const friend = ctx.village?.nearby;
        if (id === "feed" && friend) ctx.spawnBurst(friend.x, friend.y + 1.25, friend.z, 0xff608a, 10);
        if (id === "picked") ctx.spawnBurst(patch.x, ctx.getGroundHeight(patch.x, patch.z) + .4, patch.z, 0xff508e, 9);
      },
      dispose: models.dispose,
    };
  },
  Overlay: FriendBook,
};

function FriendBook({ ctx, session, onClose }: WorldActivityOverlayProps) {
  const { storage, village } = ctx;
  const field = village?.field;
  const en = ctx.locale === "en";
  const lang = en ? 1 : 0;
  const [selected, select] = useState<Species>(
    species.find(id => id === session.payload) ?? field?.nearby?.species ?? field?.companion?.species ?? "rabbit");
  const [message, show] = useState("");
  const [name, setName] = useState("");
  const [walking, setWalking] = useState(field?.companion?.species);
  const pending = useRef(false);
  const key = bond(selected);
  const hearts = Math.min(3, storage.getRecord(key));
  const ownName = storage.getNote(key);
  const here = { x: ctx.playerX, z: ctx.playerZ };
  const friend = field?.nearest(here, selected);
  const near = !!friend && Math.hypot(friend.x - here.x, friend.z - here.z) <= 4.6;
  const snacks = food.filter(entry => storage.getItemCount(entry.itemId) > 0);
  const display = ownName ?? pets[selected][lang];

  async function feed(itemId: string) {
    if (pending.current || !near || hearts >= 3) return;
    pending.current = true;
    try {
      const result = await storage.mutate({ itemDeltas: [{ id: itemId, delta: -1 }],
        recordOps: [{ id: key, mode: "add", expected: hearts, value: 1 }] });
      if (!result.applied) return show(saveError[en ? "en" : "ko"]);
      ctx.playSfx(hearts === 2 ? "chime" : "pop");
      ctx.sendEngineCommand("feed", selected);
      show(hearts === 2 ? en ? "Friends! Give your pal a name." : "친구가 됐어요. 이름을 지어 주세요." :
        en ? "Munch, munch!" : "오물오물 먹어요!");
    } finally { pending.current = false; }
  }

  async function nameFriend() {
    if (!name.trim() || pending.current) return;
    pending.current = true;
    try {
      const result = await storage.mutate({ noteOps: [{ id: key, value: name.trim(), expected: null }] });
      if (!result.applied) return show(saveError[en ? "en" : "ko"]);
      ctx.playSfx("chime");
      show("");
      setName("");
    } finally { pending.current = false; }
  }

  function visit(destination: { x: number; z: number }, label: string, distance: number) {
    const spot = field?.approach(destination, distance);
    if (spot) village?.visit(spot, label, destination);
    else show(en ? "No safe place to land." : "착지할 곳을 찾지 못했어요.");
  }

  return (
    <div className="the-world-fair is-friends" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <section className="the-world-panel the-world-fair-sheet" role="dialog" aria-label={en ? "Animal friends" : "동물 친구"}>
        <header>
          <WorldIcon name="leaf" size={18} tone="moss" />
          <strong>{en ? "Animal friends" : "동물 친구"}</strong>
          <button type="button" aria-label={en ? "Close" : "닫기"} onClick={onClose}><WorldIcon name="close" size={15} /></button>
        </header>
        <div className="the-world-fair-row">
          {species.map(s => <button key={s} type="button" aria-pressed={selected === s}
            onClick={() => { if (pending.current) return; select(s); show(""); setName(""); }}>{pets[s][lang]}</button>)}
        </div>
        <div className="the-world-fair-row">
          <strong>{display}</strong>
          <strong className="the-world-fair-hearts" aria-label={`${hearts}/3`}>{"♥".repeat(hearts)}{"♡".repeat(3 - hearts)}</strong>
        </div>
        {!ownName && hearts < 3 ? (
          <>
            {!near ? <button type="button" disabled={!friend} onClick={() => friend && visit(friend, display, 2.7)}>
              {en ? "Visit" : "찾아가기"}</button> : (
              <div className="the-world-fair-row">
                {snacks.map(({ itemId, name: title }) => <button type="button" key={itemId} onClick={() => void feed(itemId)}>
                  {en ? `Give ${title.en}` : `${title.ko} 건네기`} · {storage.getItemCount(itemId)}
                </button>)}
              </div>
            )}
            {!snacks.length && <button type="button" onClick={() => visit(patch, en ? "Wildflowers" : "들꽃", 2)}>
              {en ? "Pick flowers in the plaza" : "광장에서 들꽃 따러 가기"}</button>}
          </>
        ) : !ownName ? (
          <form className="the-world-fair-row" onSubmit={e => { e.preventDefault(); void nameFriend(); }}>
            <input aria-label={en ? "Name" : "이름"} placeholder={en ? "Name" : "이름"} maxLength={16}
              value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.stopPropagation()} />
            <button type="submit" disabled={!name.trim()}>{en ? "Name friend" : "이름 짓기"}</button>
          </form>
        ) : (
          <div className="the-world-fair-row">
            <button type="button" disabled={!friend} onClick={() => {
              if (!friend || !field) return;
              const stop = walking === selected;
              field.follow(stop ? null : friend);
              setWalking(stop ? undefined : selected);
              ctx.playSfx("chime");
              onClose();
            }}>{walking === selected ? en ? "Rest" : "쉬기" : en ? "Call for a walk" : "불러서 같이 산책"}</button>
            {selected === "deer" && <button type="button" onClick={() => {
              if (!field || !friend) return;
              if (!near) return visit(friend, display, 2.7);
              field.follow(friend);
              if (ctx.startRide(field.ride(friend))) onClose();
              else show(en ? "Dismount first." : "먼저 타고 있던 곳에서 내려 주세요.");
            }}>{near ? en ? "Ride" : "등에 타기" : en ? "Visit to ride" : "타러 가기"}</button>}
          </div>
        )}
        {message && <p role="status">{message}</p>}
      </section>
    </div>
  );
}
