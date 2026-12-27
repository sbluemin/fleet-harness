import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { BUBBLE_ITEM_ID } from "../activities/bubble-play/bubble-play-copy.js";
import { MUSHROOM_SPECIES } from "../activities/mushroom-codex/catalog.js";
import { BEACH_FIND_BY_ID } from "../activities/shell-snack-share/catalog.js";
import { getSeasonMaterial } from "../props/season-materials.js";
import { WorldIcon } from "./world-icons.js";

export function WorldMaterialArt({ id, size = 28 }: { id: string; size?: number }) {
  const seasonal = getSeasonMaterial(id);
  if (seasonal) return <img width={size} height={size} src={seasonal.image} alt="" draggable={false} />;
  const mushroom = MUSHROOM_SPECIES.find(m => m.itemId === id);
  const salt = BATH_SALTS.find(s => s.itemId === id);
  const find = BEACH_FIND_BY_ID.get(id);
  const color = mushroom?.capColorCss ?? salt?.swatchCss
    ?? (find && `#${find.colorHex.toString(16).padStart(6, "0")}`);
  if (!color) {
    if (id.startsWith("snack:")) return <WorldIcon name="fire" size={size} tone="amber" />;
    return <WorldIcon name={id === BUBBLE_ITEM_ID ? "rain" : "sparkle"} size={size} tone="teal" />;
  }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" stroke="currentColor" strokeWidth="1.25"
      strokeLinejoin="round" fill={color}>
      {mushroom ? <>
        <path fill="var(--world-read-glass-strong)" d="M13 14q0 5-3 11c0 5 12 5 12 0q-3-6-3-11Z" />
        <path d="M2 17C3 9 10 3 16 3s13 6 14 14c-1 5-27 5-28 0Z" />
        <g fill="white" stroke="none"><circle cx="10" cy="13" r="3"/><circle cx="18" cy="8" r="2"/><circle cx="23" cy="15" r="2"/></g>
      </> : salt ? <>
        <path d="M11 5h10v6q9 4 6 15c0 3-22 3-22 0q-3-11 6-15Z" />
        <path fill="var(--world-read-glass-strong)" d="M9 4h14v4H9zM5 19q5-3 11 0t11 0v5H5z"/>
      </> : find?.meshKind === "driftwood" ? <>
        <path d="M4 21 16 13 18 6 21 5 21 10 26 7 30 12 9 28Z" />
        <ellipse cx="7" cy="24" rx="3" ry="5" transform="rotate(-37 7 24)" />
        <path d="M12 20l12-8" opacity=".6"/>
      </> : find?.meshKind === "starfish" ? <>
        <path d="M16 2l4 10 10 1-8 6 3 10-9-6-9 6 3-10-8-6 10-1Z"/>
      </> : find?.meshKind === "sea_glass" ? <>
        <path d="M6 11l12-8 10 9-6 14-13 2-5-9Z"/>
        <path d="M6 11l14 3 2 12M20 14l8-2" fill="none" opacity=".5"/>
      </> : find?.meshKind === "message_bottle" ? <>
        <path d="m19 4 8 6-4 5q1 2-1 5l-8 9-11-8 8-10q2-2 4-2Z"/>
        <path d="m16 6 9 7M9 15l9 7" strokeWidth="3"/>
      </> : find?.meshKind === "amber_kelp" ? <>
        <path d="M8 29C3 20 15 18 9 9s10-6 13-3-3 5 0 10-5 8-14 13Z"/>
        <path d="M8 29Q21 13 15 7" fill="none"/>
      </> : <>
        <path d="M13 27 3 15Q1 10 7 10q0-5 6-4 3-5 7 0 5-1 5 4 6 0 4 5L19 27Z"/>
        <path fill="none" d="M7 10l7 14M13 6l2 18M20 6l-3 18M25 10l-7 14" opacity=".55"/>
      </>}
    </svg>
  );
}
