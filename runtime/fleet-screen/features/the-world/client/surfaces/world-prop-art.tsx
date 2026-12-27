import type { WorldProp } from "../props/contract.js";
import { WORLD_PROP_SETS } from "../props/index.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";

const images = import.meta.glob<string>("../props/sets/*/*.webp", {
  eager: true, query: "?url", import: "default",
});
const thumbnails = new Map<string, string>();
for (const set of WORLD_PROP_SETS) {
  for (const prop of set.props) {
    const file = prop.model.replace(/\.glb$/, ".webp");
    const url = images[`../props/sets/${set.id}/${file}`];
    if (url) thumbnails.set(prop.id, url);
  }
}

const slotIcons: Record<WorldProp["slot"], WorldIconName> = {
  head: "hat", face: "inspect", neck: "sakura", back: "cape",
  hand: "baton", buddy: "cheer", halo: "sun", trail: "rainbow",
};

export function PropArt({ prop, hidden = false }: { prop: WorldProp; hidden?: boolean }) {
  const src = thumbnails.get(prop.id);
  return (
    <span aria-hidden="true" className={`the-world-prop-art${hidden ? " is-secret" : ""}`}>
      {src ? <img src={src} alt="" draggable={false} /> : <WorldIcon name={slotIcons[prop.slot]} size={32} />}
    </span>
  );
}
