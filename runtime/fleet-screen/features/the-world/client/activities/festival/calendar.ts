import type { WorldChallengeAtmosphere } from "../activity-contract.js";

export const FESTIVALS = [
  { id: "lantern", model: "Lantern", ko: "설날", en: "Seollal", icon: "sparkle", scale: 2.1 },
  { id: "blossoms", model: "Blossoms", ko: "벚꽃", en: "Blossoms", icon: "leaf", scale: 1.04 },
  { id: "sparkler", model: "Sparkler", ko: "여름 불꽃", en: "Fireworks", icon: "sun", scale: 1.7 },
  { id: "moon", model: "Moon", ko: "한가위", en: "Chuseok", icon: "moon", scale: 2.8 },
  { id: "parcel", model: "Parcel", ko: "크리스마스", en: "Christmas", icon: "gift", scale: 1.2 },
] as const;

export type Festival = (typeof FESTIVALS)[number];
const DAY = 86_400_000;
const KST = 9 * 3_600_000;
const lunar = new Intl.DateTimeFormat("ko-KR-u-ca-dangi", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const windows = new Map<number, readonly number[]>();

// 윤달에는 월에 '윤'이 붙는다. 정월 초하루와 팔월 보름은 평달만 찾는다.
function lunarHoliday(year: number, firstMonth: number, month: number, day: number) {
  const start = Date.UTC(year, firstMonth - 1, 15);
  if (lunar.resolvedOptions().calendar !== "dangi") return Infinity;
  for (let n = 0; n < 58; n++) {
    const date = start + n * DAY;
    const parts = lunar.formatToParts(date);
    if (parts.find(p => p.type === "month")?.value === String(month)
      && parts.find(p => p.type === "day")?.value === String(day)) return date;
  }
  return Infinity;
}

function festivalStarts(year: number) {
  let starts = windows.get(year);
  if (!starts) {
    starts = [
      lunarHoliday(year, 1, 1, 1) - 3 * DAY, Date.UTC(year, 3, 1), Date.UTC(year, 7, 1),
      lunarHoliday(year, 8, 8, 15) - 3 * DAY, Date.UTC(year, 11, 22),
    ];
    windows.set(year, starts);
  }
  return starts;
}

export function calendar(now = Date.now()) {
  const date = now + KST;
  const year = new Date(date).getUTCFullYear();
  return FESTIVALS.map((festival, index) => {
    const start = festivalStarts(year)[index]!;
    const next = date >= start + 7 * DAY ? festivalStarts(year + 1)[index]! : start;
    return { ...festival, active: date >= next, first: Number.isFinite(next) ? new Date(next - KST) : null };
  });
}

export const nightSky = { time: "night", weather: "clear" } as const;
const skies: Record<Festival["id"], WorldChallengeAtmosphere> = {
  lantern: nightSky,
  blossoms: { time: "day", weather: "sakura" },
  sparkler: nightSky,
  moon: nightSky,
  parcel: { time: "night", weather: "snow" },
};
export function festivalSky(payload: unknown) {
  const festival = FESTIVALS.find(f => f.id === payload);
  return festival ? skies[festival.id] : undefined;
}
