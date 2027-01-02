import type { CSSProperties } from "react";

import { WORLD_FISH_SPECS, type WorldFishId } from "../../../shared/world-fish-catalog.js";
import "./moves.css";

/** 물가에서 만나는 것 하나의 그림. 색은 도감 자료의 색을 그대로 쓴다. */
export function FishArt({ id, width = 64 }: { readonly id: WorldFishId; readonly width?: number | undefined }) {
  const spec = WORLD_FISH_SPECS.find((fish) => fish.id === id);
  const long = id === "echo_eel" || id === "sailfish";
  const style = { color: `#${(spec?.colorHex ?? 0).toString(16).padStart(6, "0")}` } satisfies CSSProperties;
  return (
    <svg className="twk-moves-fish" width={width} height={Math.round(width * 0.62)} viewBox="0 0 100 62" style={style} aria-hidden="true">
      {id === "moon_jelly" ? (
        <>
          <path className="is-fin" d="M34 32c-4 8 4 12 0 22M46 34c-3 8 3 14 0 24M58 34c3 8-3 14 0 22M68 32c4 8-4 10 0 20" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
          <path d="M24 34C24 14 36 4 50 4s26 10 26 30c-8 5-12-2-17 1-4 3-6 3-9 0-3 3-6 3-10 0-4-3-8 4-16-1Z" />
        </>
      ) : id === "star_shell" ? (
        <>
          <path d="M42 56 24 34Q18 20 30 18q2-12 14-8 6-8 12 0 12-4 14 8 12 2 6 16L58 56Z" />
          <path d="m31 19 13 34M44 10l4 42M56 10l-4 42M69 19 56 53" fill="none" stroke="white" strokeOpacity="0.5" strokeWidth="2.4" />
        </>
      ) : id === "message_bottle" ? (
        <g transform="rotate(-24 50 31)">
          <path d="M22 18h36q6 0 10 5h14v16H68q-4 5-10 5H22q-7 0-7-7V25q0-7 7-7Z" fillOpacity="0.6" />
          <path d="M26 25h26v12H26z" fill="white" />
          <path className="is-fin" d="M82 21h8v20h-8z" />
        </g>
      ) : (
        <>
          <path className="is-fin" d="M74 31c10-12 16-14 22-14-4 8-4 20 0 28-6 0-12-2-22-14z" />
          <path className="is-fin" d={id === "sailfish" ? "M26 18C34 2 58-2 72 10c-6 4-8 8-8 12Z" : "M40 12c4-8 14-11 22-9-2 5-4 8-4 11M44 51c2 6 8 9 14 8-1-4-2-7-3-9"} />
          <path d={long ? "M4 32C18 20 40 18 54 20c12 2 20 7 24 11-5 5-14 11-28 12C32 44 16 40 4 32z" : "M8 33C18 14 38 8 54 12c12 3 20 12 24 19-5 8-14 18-28 20C32 54 16 48 8 33z"} />
          <path d={long ? "M28 24c4 4 4 12 0 16" : "M30 20c6 6 6 18 0 26"} fill="none" stroke="white" strokeOpacity="0.5" strokeWidth="2" />
          <circle cx="20" cy="29" r="3.6" fill="black" fillOpacity="0.75" />
          <circle cx="19" cy="28" r="1.2" fill="white" />
        </>
      )}
    </svg>
  );
}
