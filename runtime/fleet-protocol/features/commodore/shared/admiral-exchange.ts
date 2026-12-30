/**
 * 사령관 대화에 서는 제독과의 주고받음. 사람의 1:1 기록(`CommodoreTranscriptEntry`)과 섞지 않고 따로 보낸다 —
 * 읽음·미읽음·미리보기·쪽 크기는 사람의 기록만 세고, 화면이 그릴 때만 두 줄기를 `seq` 순서로 합친다.
 */

/** 처리한 일의 갈래. 도구 이름과 인자는 싣지 않고 몇 번 했는지만 센다. */
export const COMMODORE_ADMIRAL_STEPS = ["fetch", "read", "edit", "run", "goal", "message", "other"] as const;
export type CommodoreAdmiralStep = (typeof COMMODORE_ADMIRAL_STEPS)[number];
export type CommodoreAdmiralCounts = Partial<Record<CommodoreAdmiralStep, number>>;

export interface CommodoreAdmiralReport {
  readonly at: number;
  readonly text: string;
}

/** `id`는 위임이나 질문의 id다. 같은 `id`의 줄이 한 묶음이고, 화면에는 보이지 않는다. */
export type CommodoreAdmiralLine = { readonly seq: number; readonly at: number; readonly id: string } & (
  /** `earlier`는 이 쪽보다 앞에서 온 요청이다. 이어지는 보고를 펼칠 때 쓸 글만 전하고 그 자리에 세우지 않는다. */
  | { readonly kind: "request"; readonly text: string; readonly question?: true; readonly messageId?: string; readonly attachmentIds?: readonly string[]; readonly earlier?: true }
  | { readonly kind: "turn" }
  /** 이어진 도구 줄을 접은 셈. `through`는 접힌 마지막 줄의 seq다. */
  | { readonly kind: "steps"; readonly counts: CommodoreAdmiralCounts; readonly through: number }
  | { readonly kind: "said"; readonly text: string }
  /** 보고 도구를 불렀다. 글은 턴이 끝날 때(`end`) 온다. 이 뒤에 덧붙인 인사는 보이지 않는다. */
  | { readonly kind: "reported" }
  /** 한 턴의 마지막이 아닌 보고. 곧이어 `end`가 온다. */
  | { readonly kind: "progress"; readonly text: string }
  | { readonly kind: "end"; readonly outcome: "ok" | "error" | "cancelled"; readonly reports: readonly CommodoreAdmiralReport[]; readonly counts?: CommodoreAdmiralCounts; readonly error?: string; readonly detail?: string }
  /** 턴 밖에서 닫힌 일의 보고. */
  | { readonly kind: "report"; readonly reports: readonly CommodoreAdmiralReport[] }
  | { readonly kind: "failed"; readonly error: string; readonly detail?: string }
  | { readonly kind: "dropped"; readonly recalled: boolean; readonly error: string; readonly detail?: string }
  | { readonly kind: "ask" }
  | { readonly kind: "answered" }
);

export function addAdmiralCounts(into: CommodoreAdmiralCounts, add: CommodoreAdmiralCounts | undefined): CommodoreAdmiralCounts {
  if (!add) return into;
  const next: CommodoreAdmiralCounts = { ...into };
  for (const step of COMMODORE_ADMIRAL_STEPS) if (add[step]) next[step] = (next[step] ?? 0) + add[step];
  return next;
}

const throughOf = (line: CommodoreAdmiralLine): number => line.kind === "steps" ? line.through : line.seq;

/** 새 줄을 잇는다. 이미 받은 줄이면 그대로 두고, 같은 묶음에 이어진 도구 줄은 하나로 접는다. */
export function appendAdmiralLine(lines: readonly CommodoreAdmiralLine[], line: CommodoreAdmiralLine): readonly CommodoreAdmiralLine[] {
  const last = lines.at(-1);
  if (!last) return [line];
  if (line.seq <= throughOf(last)) return lines;
  if (last.kind === "steps" && line.kind === "steps" && last.id === line.id) {
    return [...lines.slice(0, -1), { ...last, counts: addAdmiralCounts(last.counts, line.counts), through: line.through }];
  }
  return [...lines, line];
}

/**
 * `newer`는 `older`보다 뒤의 쪽이다. 겹치는 자리는 `older`가 옳고, 앞 쪽에서 온 요청은 진짜 줄이 오면 걷는다.
 * 쪽을 읽는 사이 이어진 도구 줄은 같은 자리에서 시작한 더 긴 셈이 옳다.
 */
export function joinAdmiralLines(older: readonly CommodoreAdmiralLine[], newer: readonly CommodoreAdmiralLine[]): readonly CommodoreAdmiralLine[] {
  const real = new Set(older.flatMap((line) => line.kind === "request" && !line.earlier ? [line.id] : []));
  const known = new Set(older.flatMap((line) => line.kind === "request" ? [line.id] : []));
  const end = older.reduce((max, line) => line.kind === "request" && line.earlier ? max : Math.max(max, throughOf(line)), -1);
  const grown = new Map(newer.flatMap((line) => line.kind === "steps" && line.seq <= end && line.through > end ? [[`${line.id}\0${line.seq}`, line] as const] : []));
  return [...older.map((line) => line.kind === "steps" ? grown.get(`${line.id}\0${line.seq}`) ?? line : line), ...newer.filter((line) => line.kind === "request" && line.earlier ? !real.has(line.id) && !known.has(line.id) : line.seq > end)];
}
