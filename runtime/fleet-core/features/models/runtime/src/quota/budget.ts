export const LEDGER_TIME_ZONE = "America/Los_Angeles";
const PICO_USD_SCALE = 10n ** 12n;
const MAX_BUDGET_PICO_USD = 10n ** 21n; // $1,000,000,000 — 입력 상한(사람이 넣는 예산)

/** pico-USD 정수 → USD 십진 문자열. 후행 0은 지우되 정수부는 그대로 둔다("20", "0.0000035"). */
export function usdFromPicoUsd(pico: bigint): string {
  const negative = pico < 0n;
  const absolute = negative ? -pico : pico;
  const whole = absolute / PICO_USD_SCALE;
  const fraction = (absolute % PICO_USD_SCALE).toString().padStart(12, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}${fraction.length > 0 ? `.${fraction}` : ""}`;
}

/** USD 십진 문자열 → pico-USD 정수. 최대 12자리 소수. 형식이 다르면 undefined. */
export function picoUsdFromUsd(value: string): bigint | undefined {
  const match = /^(\d{1,15})(?:\.(\d{1,12}))?$/.exec(value.trim());
  if (!match) return undefined;
  const whole = BigInt(match[1] ?? "0");
  const fraction = (match[2] ?? "").padEnd(12, "0");
  return whole * PICO_USD_SCALE + BigInt(fraction.length > 0 ? fraction : "0");
}

/**
 * 사람이 넣은 예산 상한 → 저장 형식(USD 십진 문자열). 0 이하·숫자 아님·상한 초과는 undefined다.
 */
export function normalizeBudgetUsd(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const pico = picoUsdFromUsd(String(value).trim().replace(/^\$/, ""));
  if (pico === undefined || pico <= 0n || pico > MAX_BUDGET_PICO_USD) return undefined;
  return usdFromPicoUsd(pico);
}

/** `spent / budget` 백분율(소수 한 자리). 예산이 0이면 0으로 나누지 않는다. */
export function budgetUsedPercent(spentPicoUsd: bigint, budgetPicoUsd: bigint): number | undefined {
  if (budgetPicoUsd <= 0n) return undefined;
  // 반올림 나눗셈 — 부동소수를 거치지 않는다.
  const tenths = (spentPicoUsd * 1_000n + budgetPicoUsd / 2n) / budgetPicoUsd;
  return Number(tenths) / 10;
}

/**
 * 레거시 v1 주별 원장을 v2 누적 원장으로 1회 승계할 때 전환 시점의 주 키·경계를 구한다.
 *
 * 기존 v1 주 경계는 America/Los_Angeles 월요일 00:00 시작·다음 월요일 00:00 리셋이었고,
 * 키는 그 주 월요일의 달력 날짜("2026-11-16")다. 현재 누적 원장(v2)은 주 경계를 쓰지 않는다.
 */
export function spendWeekBounds(at: number): { readonly key: string; readonly periodStart: number; readonly resetsAt: number } {
  const parts = LA_DATE_FORMAT.formatToParts(new Date(at));
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  // 태평양시 달력 날짜의 요일은 그 날짜를 UTC 자정으로 세운 순간의 요일과 같다.
  const localDay = Date.UTC(year, month - 1, day);
  const sinceMonday = (new Date(localDay).getUTCDay() + 6) % 7;
  const monday = new Date(localDay - sinceMonday * DAY_MS);
  const nextMonday = new Date(localDay + (7 - sinceMonday) * DAY_MS);
  const startYear = monday.getUTCFullYear();
  const startMonth = monday.getUTCMonth() + 1;
  const startDay = monday.getUTCDate();
  const nextYear = nextMonday.getUTCFullYear();
  const nextMonth = nextMonday.getUTCMonth() + 1;
  const nextDay = nextMonday.getUTCDate();
  return {
    key: `${startYear}-${twoDigits(startMonth)}-${twoDigits(startDay)}`,
    periodStart: zonedMidnightEpoch(startYear, startMonth - 1, startDay),
    resetsAt: zonedMidnightEpoch(nextYear, nextMonth - 1, nextDay),
  };
}

const DAY_MS = 86_400_000;

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}
const LA_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: LEDGER_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * 태평양시 달력 날짜(기본 1일)의 자정 epoch ms. UTC 벽시계로 자정을 잡은 뒤 그 순간의 오프셋만큼
 * 밀고, 오프셋이 바뀔 수 있는 경계를 대비해 한 번 더 수렴시킨다(DST 전환은 3월·11월의 일요일이라
 * 대개 월요일 경계와 겹치지 않지만, 계산이 그 사실에 기대지 않게 한다).
 */
function zonedMidnightEpoch(year: number, monthIndex: number, day = 1): number {
  const utcMidnight = Date.UTC(year, monthIndex, day);
  let instant = utcMidnight;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    instant = utcMidnight - timeZoneOffsetMs(instant);
  }
  return instant;
}

/** 그 순간의 태평양시 오프셋(ms). 예: PST = -8h → -28_800_000. */
function timeZoneOffsetMs(instant: number): number {
  try {
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: LEDGER_TIME_ZONE,
      timeZoneName: "longOffset",
    }).formatToParts(new Date(instant)).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
    const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name);
    if (!match) return 0;
    const sign = match[1] === "-" ? -1 : 1;
    return sign * (Number(match[2] ?? "0") * 3_600_000 + Number(match[3] ?? "0") * 60_000);
  } catch {
    // 시간대 데이터가 없는 런타임은 UTC로 접는다 — 지출을 지어내기보다 한 경계만 어긋나게 둔다.
    return 0;
  }
}
