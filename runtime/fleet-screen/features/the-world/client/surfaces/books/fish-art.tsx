import { useId, type CSSProperties, type ReactNode } from "react";

import { WORLD_FISH_SPECS, type WorldFishId } from "../../../shared/world-fish-catalog.js";
import "./fish-art.css";

/**
 * 어종마다 몸과 지느러미가 다른 벡터 그림. 색은 3D 물고기와 같은 `colorHex`에서 나온다.
 * 머리는 왼쪽이고 그림 칸은 100×62다. 도감, 연못, 낚시 카드가 함께 쓴다.
 */
interface FishShape {
  readonly body: string;
  /** 꼬리와 지느러미. 몸보다 진하다. */
  readonly fins: string;
  /** 몸 위의 무늬. 흰 칠과 흰 선뿐이다. */
  readonly marks?: ReactNode;
  /** 수염처럼 가는 선. */
  readonly lines?: string;
  readonly eye?: readonly [number, number];
}

const gill = (x: number, top: number, bottom: number) =>
  <path className="is-line" d={`M${x} ${top}q6 ${(bottom - top) / 2} 0 ${bottom - top}`} />;
const dots = (...at: readonly (readonly [number, number, number?])[]) =>
  at.map(([x, y, r = 2]) => <circle key={`${x}:${y}`} cx={x} cy={y} r={r} />);
const star = (x: number, y: number, s: number) =>
  <path d={`M${x} ${y - s}l${s * 0.3} ${s * 0.7} ${s * 0.7} ${s * 0.3}-${s * 0.7} ${s * 0.3}-${s * 0.3} ${s * 0.7}-${s * 0.3}-${s * 0.7}-${s * 0.7}-${s * 0.3} ${s * 0.7}-${s * 0.3}z`} />;

const SLIM = "M7 32C20 19 50 15 78 31 52 46 20 45 7 32z";
const TROUT = "M6 32C17 17 41 12 60 19c10 3 16 8 20 12-5 7-12 12-26 14C34 48 15 44 6 32z";
const OVAL = "M8 33C18 14 38 8 54 12c12 3 20 12 24 19-5 8-14 18-28 20C32 54 16 48 8 33z";
const DEEP = "M10 33C16 13 36 4 54 9c12 4 20 14 24 22-5 10-15 20-30 22C30 55 16 47 10 33z";
const PERCH = "M7 34C14 21 30 14 46 15c16 1 26 9 32 16-7 7-16 14-32 16C28 49 14 45 7 34z";
const GROUND = "M6 34C7 21 22 14 38 18c18 3 32 9 42 14-12 5-26 13-44 15C20 49 7 46 6 34z";

const FORK = "M75 31c8-4 14-10 20-14-4 9-4 19 0 28-6-4-12-10-20-14z";
const FAN = "M74 31c10-12 16-14 22-14-4 8-4 20 0 28-6 0-12-2-22-14z";
const SQUARE = "M76 31l17-14q-3 14 0 28z";
const ROUND = "M76 32c8-9 15-10 19-7 3 4 3 11 0 14-4 3-11 2-19-7z";
const CRESCENT = "M76 31C84 22 89 13 97 6c-5 15-5 35 0 50-8-7-13-16-21-25z";

const SHAPES: Readonly<Record<WorldFishId, FishShape>> = {
  meadow_minnow: {
    body: SLIM, eye: [19, 30],
    fins: `${FORK}M42 20q8-10 17-7-4 4-3 9zM46 42q4 8 11 9-2-5-1-10z`,
    marks: <>{gill(29, 23, 41)}<path className="is-line" d="M36 31q20-3 36 0" /></>,
  },
  cherry_loach: {
    body: "M7 33C10 23 28 22 46 25s28 2 36 6c-8 6-20 9-36 11S11 43 7 33z", eye: [17, 31],
    fins: `${ROUND}M48 25q6-9 15-7-3 4-1 9zM30 43q3 7 10 7-1-5 1-9z`, lines: "M8 36q-5 3-4 9M12 39q-3 4 0 9",
    marks: <>{dots([36, 30, 2.6], [47, 32, 3], [58, 31, 2.6], [68, 32, 2])}</>,
  },
  star_shell: {
    body: "M10 37a27 22 0 1 0 54 0 27 22 0 1 0-54 0zM47 26a15 14 0 1 0 30 0 15 14 0 1 0-30 0zM67 16a9 9 0 1 0 18 0 9 9 0 1 0-18 0zM80 8a5 5 0 1 0 10 0 5 5 0 1 0-10 0z",
    fins: "",
    marks: <><path className="is-patch" d="M16 42c0-11 8-17 15-14 8 4 6 20-2 24-8 3-13-2-13-10z" /><path className="is-line" d="M49 18q11 15 7 33M69 13q7 10 1 21M81 10q4 6 1 12" />{star(44, 36, 6)}</>,
  },
  golden_koi: {
    body: OVAL, eye: [20, 30],
    fins: "M73 31c8-16 17-22 25-23-7 9-9 17-7 23-2 7 0 15 7 23-9-1-17-7-25-23zM38 12c5-9 17-12 26-9-3 5-3 8-2 13M42 51c1 7 7 10 15 9-2-4-2-7-2-11",
    lines: "M9 35q-4 2-5 6",
    marks: <><path className="is-patch" d="M34 13c12-4 24 0 26 6-3 7-20 8-26 2-3-3-3-6 0-8zM52 36c8-4 16-4 18 0-4 7-12 11-17 9-4-2-4-7-1-9z" />{gill(29, 20, 46)}</>,
  },
  starlight_trout: {
    body: TROUT, eye: [18, 30],
    fins: `${SQUARE}M38 16q5-10 17-9-1 5 2 11zM66 21q4-5 8-3-3 3-2 7zM42 46q4 9 13 8-2-5-1-10z`,
    marks: <>{gill(28, 22, 42)}{star(40, 25, 5)}{star(54, 32, 6)}{star(66, 28, 4)}</>,
  },
  moon_jelly: {
    body: "M21 33C21 13 34 4 50 4s29 9 29 29c-6 5-10 0-14.500 0S56 38 50 38s-10-5-14.500-5S27 38 21 33z",
    fins: "", lines: "M31 37q-6 8 0 13t-2 9M43 39q-4 8 1 12t-2 9M57 39q5 7 0 12t2 9M69 37q5 8 0 13t2 9",
    marks: <><path className="is-patch" d="M30 24c2-9 9-14 17-14-6 4-9 8-10 15-2 4-8 4-7-1z" />{dots([52, 22, 3], [62, 19, 2.4], [67, 27, 2])}</>,
  },
  rainbow_carp: {
    body: OVAL, eye: [20, 30],
    fins: "M74 31c10-14 17-17 24-17-5 9-5 24 0 33-7 0-14-2-24-16zM34 13C42 1 58 0 70 8c-5 3-7 6-6 12M44 51c2 7 9 10 16 8-2-4-3-7-3-10",
    lines: "M9 35q-4 2-5 6",
    marks: <>{gill(29, 20, 46)}<path className="is-line" d="M40 20q6 5 0 10 6 5 0 10M50 18q6 5 0 10 6 5 0 10M60 21q6 5 0 10 5 4 0 9" /></>,
  },
  message_bottle: {
    body: "M8 36c0-9 6-15 15-15h36c6 0 8-5 15-5h6v20h-6c-7 0-9 15-15 15H23C14 51 8 45 8 36z",
    fins: "M80 18h10q3 0 3 3v10q0 3-3 3H80z",
    marks: <><path className="is-patch" d="M20 29h30v14H20z" /><path className="is-line" d="M14 30q2-4 7-5" /></>,
  },
  lotus_bream: {
    body: DEEP, eye: [22, 28],
    fins: `${FAN}M32 11C42-2 62-2 74 20l-6 2zM42 53q12 10 28-10l-6-2z`,
    marks: <>{gill(31, 18, 46)}<path className="is-line" d="M42 20q7 12 0 24M53 18q7 13 0 26M64 22q5 10 0 18" /></>,
  },
  jade_dace: {
    body: SLIM, eye: [19, 30],
    fins: `${FORK}M44 20q3-9 13-9-1 5 2 10zM52 43q5 7 12 5-3-3-3-7z`,
    marks: <>{gill(29, 23, 41)}<path className="is-patch" d="M34 29q20-6 40 2-20 1-40 4z" /></>,
  },
  lantern_catfish: {
    body: GROUND, eye: [20, 27],
    fins: `${ROUND}M42 19q4-9 12-8-2 4 0 11zM34 47q20 10 38-9l-6-2z`,
    lines: "M8 39q-6 4-6 12M14 43q-3 7 1 13M8 28Q2 24 2 15",
    marks: <>{dots([38, 28, 2.4], [48, 33, 3], [60, 31, 2.2], [30, 38, 2])}</>,
  },
  firefly_perch: {
    body: PERCH, eye: [19, 30],
    fins: `${ROUND}M28 18l2-12 7 8 4-11 6 10 6-9 4 11 7-4 1 13zM46 47q6 9 15 6-3-4-2-10z`,
    marks: <>{gill(29, 20, 43)}{dots([40, 26, 3], [50, 36, 3.4], [58, 25, 3], [67, 32, 2.4], [40, 39, 2])}</>,
  },
  sand_goby: {
    body: GROUND, eye: [18, 24],
    fins: `${ROUND}M34 17q4-10 12-8 0 5 2 11zM54 22q8-8 18-3l-4 9zM28 47q2 9 12 10-2-6 0-11z`,
    marks: <>{dots([32, 27], [42, 34, 2.4], [52, 28], [62, 34], [28, 40], [46, 42])}</>,
  },
  copper_dace: {
    body: SLIM, eye: [19, 30],
    fins: `${FORK}M40 20q10-11 20-5-5 3-4 8zM44 43q6 9 14 7-3-4-2-9z`,
    marks: <>{gill(29, 23, 41)}<path className="is-line" d="M38 22v19M47 20v23M56 21v21M65 25v13" /></>,
  },
  mesa_perch: {
    body: PERCH, eye: [19, 30],
    fins: `${SQUARE}M26 19l4-13 6 7 5-10 6 9 6-8 5 10 9-3-1 14zM44 47q8 10 20 4-4-3-4-9z`,
    marks: <>{gill(29, 20, 43)}<path className="is-patch" d="M40 16h6q4 15 0 31h-6q5-15 0-31zM55 18h5q5 13 0 25h-5q4-12 0-25z" /></>,
  },
  echo_eel: {
    body: "M5 27C8 15 21 13 32 20c10 6 13 16 25 16s16-12 28-16c6-2 10 0 12 3-8 2-12 8-18 14-9 8-19 13-31 11C32 46 28 35 19 34 11 33 3 34 5 27z",
    fins: "M24 15c10-4 20 3 26 14 3 5 8 4 12 0 6-6 14-13 24-13 6 0 10 3 11 7-10-4-17 2-23 9-8 9-20 11-28 2-6-7-10-14-22-19z", eye: [14, 23],
    marks: <><path className="is-line" d="M30 27q10 14 26 15t28-16" /></>,
  },
  ice_minnow: {
    body: "M8 32C22 22 50 18 78 31 50 43 22 42 8 32z", eye: [19, 30],
    fins: `${FORK}M48 21q5-8 13-6-3 3-2 8zM50 40q5 7 12 5-3-3-3-6z`,
    marks: <>{gill(28, 25, 39)}<path className="is-patch" d="M34 26q18-5 34 3-18-1-34 0z" /></>,
  },
  frost_char: {
    body: TROUT, eye: [18, 30],
    fins: `${FORK}M38 16q7-11 18-7-3 4 0 10zM66 21q5-5 9-2-3 2-3 6zM40 46q5 10 15 7-3-4-3-9z`,
    marks: <>{gill(28, 22, 42)}{dots([38, 25, 1.8], [45, 31, 1.8], [52, 25, 1.8], [59, 31, 1.8], [66, 27, 1.6], [40, 37, 1.6], [53, 38, 1.6])}</>,
  },
  snow_trout: {
    body: TROUT, eye: [18, 30],
    fins: `${SQUARE}M40 16q3-11 15-10 1 6 4 13zM66 21q4-5 8-3-3 3-2 7zM42 46q4 9 13 8-2-5-1-10z`,
    marks: <>{gill(28, 22, 42)}<path className="is-line" d="M44 22v10M39.700 24.500l8.600 5M48.300 24.500l-8.600 5M60 27v10M55.700 29.500l8.600 5M64.300 29.500l-8.600 5" /></>,
  },
  glacier_salmon: {
    body: "M4 30C14 15 40 9 60 17c10 3 16 9 20 14-5 7-13 13-27 15C34 49 16 46 8 37l6-3z", eye: [19, 27],
    fins: `${FORK}M38 13q7-11 19-7-2 5 1 11zM66 20q5-5 9-2-3 2-3 6zM42 47q5 9 15 7-3-4-3-9z`,
    marks: <>{gill(29, 20, 43)}<path className="is-patch" d="M34 36q20 6 40-4-10 11-22 12-10 0-18-8z" /></>,
  },
  sail_damsel: {
    body: "M12 32C20 18 36 12 50 16c12 3 20 10 24 15-5 7-13 14-26 16C32 49 20 44 12 32z", eye: [23, 29],
    fins: "M34 18C40 2 54-3 70 2c-8 6-9 13-7 21zM38 46c4 14 15 19 29 16-7-7-8-13-6-20zM72 31l20-13q-5 13 0 26z",
    marks: <><path className="is-patch" d="M34 17h7q4 15 0 31h-6q4-15-1-31zM54 18h6q4 13 0 26h-5q4-13-1-26z" /></>,
  },
  foam_snapper: {
    body: DEEP, eye: [22, 28],
    fins: `${FORK}M30 12l4-9 6 5 5-8 6 7 6-6 5 9 7-1 3 11-6 3zM44 53q9 9 20 2l-2-10z`,
    marks: <>{gill(31, 18, 46)}<path className="is-line" d="M40 40q5-6 9 0t9 0 9 0" /></>,
  },
  anchor_tuna: {
    body: "M4 32C18 13 46 11 66 24l13 7-13 7C46 51 18 49 4 32z", eye: [18, 29],
    fins: `${CRESCENT}M42 16q2-11 11-14-1 9 6 17zM46 48q2 10 11 13-1-8 5-15z`,
    marks: <>{gill(29, 20, 44)}<path className="is-line" d="M50 24v17M44 34q0 8 6 8t6-8M46 28h8" /></>,
  },
  sailfish: {
    body: "M1 29l20-2C31 18 50 17 66 26l13 5-13 6C50 45 31 42 21 34z", eye: [27, 28],
    fins: `${CRESCENT}M31 22C30 5 42-3 56 3c9 4 13 11 17 24l-22-6zM42 42q2 11 11 14-1-8 5-15z`,
    marks: <><path className="is-line" d="M42 20q-2-8 1-14M52 20q0-8 2-14M62 23q0-6 1-11" /></>,
  },
};

const COLORS = new Map(WORLD_FISH_SPECS.map(({ id, colorHex }) => [id, `#${colorHex.toString(16).padStart(6, "0")}`]));

export function FishArt({ id, width = 64, hidden = false, swimming = false }: {
  readonly id: WorldFishId;
  readonly width?: number | undefined;
  /** 아직 못 만난 것은 그림자만 보인다. */
  readonly hidden?: boolean | undefined;
  /** 연못에 풀어 준 것은 물결 위에 있다. */
  readonly swimming?: boolean | undefined;
}) {
  const gradient = useId();
  const shape = SHAPES[id];
  return (
    <svg
      className={`twk-books-fish${hidden ? " is-shadow" : ""}${id === "rainbow_carp" ? " is-rainbow" : ""}`}
      width={width} height={Math.round(width * 0.66)} viewBox="0 -3 100 66" aria-hidden="true"
      style={{ "--twk-fish": COLORS.get(id) } as CSSProperties}
    >
      {hidden ? null : (
        <defs>
          <linearGradient id={gradient} x2={id === "rainbow_carp" ? "1" : "0"} y2={id === "rainbow_carp" ? "0.4" : "1"}>
            <stop className="is-a" /><stop className="is-b" offset=".5" /><stop className="is-c" offset="1" />
          </linearGradient>
        </defs>
      )}
      {shape.lines ? <path className="is-feeler" d={shape.lines} /> : null}
      <path className="is-fin" d={shape.fins} />
      <path className="is-body" d={shape.body} {...(hidden ? {} : { fill: `url(#${gradient})` })} />
      {hidden ? null : <g className="is-mark">{shape.marks}</g>}
      {shape.eye && !hidden ? <><circle className="is-eye" cx={shape.eye[0]} cy={shape.eye[1]} r="3.500" /><circle fill="white" cx={shape.eye[0] - 1} cy={shape.eye[1] - 1} r="1.200" /></> : null}
      {swimming && !hidden ? <path className="is-water" d="M14 58q6-4 12 0t12 0 12 0 12 0 12 0 12 0" /> : null}
    </svg>
  );
}
