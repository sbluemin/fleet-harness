import { isExecutionMode, type ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { compareSidebarRows } from "@fleet-console/protocol/features/objectives/shared/sidebar-rows";
import { mongleStateOf } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { CONSOLE_ROSTER_MAX_BOARD_ROWS, CONSOLE_ROSTER_MAX_COMMANDERS, CONSOLE_ROSTER_MAX_COMMODORES, CONSOLE_ROSTER_MAX_SECTIONS, CONSOLE_ROSTER_PREVIEW_MAX, type ConsoleRosterBoard, type ConsoleRosterCommander, type ConsoleRosterCommodore, type ConsoleRosterLook, type ConsoleRosterRow, type ConsoleRosterRun, type ConsoleRosterSection, type ConsoleRosterSummary, type ConsoleRosterTaskforce } from "@fleet-console/protocol/desktop/console-section";

const CONTROL = /[\u0000-\u001f\u007f]/u;
/** 치환용 — 한 줄에 제어 문자가 여럿이어도 모두 바꾼다. 하나라도 남으면 명부 검증기가 응답 전체를 거절한다. */
const CONTROL_ALL = /[\u0000-\u001f\u007f]/gu;

/**
 * 사령관 사이드바 행의 최근 응답 한 줄(`transcriptLast(..., "commodore")`)에서
 * 명부 검증기가 거절하는 제어 문자만 뺀다. 줄바꿈 접기와 160자 절단은 그 출처가 이미 한다.
 */
export function consoleRosterPreview(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const line = text.replace(CONTROL_ALL, "").trim().slice(0, CONSOLE_ROSTER_PREVIEW_MAX);
  return line.length > 0 ? line : undefined;
}

/** 지휘관 제목 — 제어 문자를 공백으로 바꾸고 계약 길이(120)에 맞춘다. 비면 그 행은 내보내지 않는다. */
export function consoleRosterTitle(text: string): string {
  return text.replace(CONTROL_ALL, " ").trim().slice(0, 120);
}

/**
 * 지휘관 행의 한 낱말. 로컬 줄의 급한 마크와 같다(side-bar-cluster-row.ts rowGlyphState): 사람의 차례·awaiting 이 running 보다 먼저다.
 * `running`·`background` 는 일하는 줄(working), 그 밖(idle·ended·unseen·검토 문구)은 quiet 다. 계약에 검토 낱말은 없다.
 */
export function consoleRosterRun(personWaiting: boolean, activities: readonly (string | null | undefined)[]): ConsoleRosterRun {
  if (personWaiting) return "waiting";
  let working = false;
  for (const activity of activities) {
    if (activity === "awaiting") return "waiting";
    if (activity === "running" || activity === "background") working = true;
  }
  return working ? "working" : "quiet";
}

/** 정렬에 필요한 사실만. 목표 저장 모양은 조립부가 읽고 여기로 접는다. */
export interface RosterCommanderSource {
  readonly id: string;
  readonly title: string;
  readonly activityAt: number;
  readonly done: number;
  readonly total: number;
  readonly run: ConsoleRosterRun;
  /** 사람의 답을 기다리는 줄 — 고정 정렬이 이것을 맨 위에 둔다. */
  readonly waiting: boolean;
  /** 아바타 책의 목표 얼굴. 없으면 null. 아직 안 읽었으면 생략. */
  readonly look?: ConsoleRosterLook | null;
  /** 최신 수행 방식. */
  readonly executionMode?: ExecutionMode;
  /** 새 화면이 자기 사이드바와 똑같이 그릴 나머지 사실. 제목·진행·얼굴·수행 방식은 위의 값을 쓴다. */
  readonly row?: Pick<ConsoleRosterRow, "activity" | "step" | "glyph" | "personTurnAt" | "due" | "notes" | "members">;
}

/** 명부 훅이 내는 한 줄. `board` 는 경로가 요약의 `boards` 로 옮긴다. */
export type RosterCommodoreEntry = ConsoleRosterCommodore & { readonly board?: ConsoleRosterBoard };

/** 옛 화면이 읽는 요약은 이 크기를 넘지 않는다. */
export const CONSOLE_ROSTER_SUMMARY_BYTES = 16_384;
/** `boards` 가 더할 수 있는 크기. 넘으면 뒤 사령관부터 빠지고, 그 사령관은 요약의 `commanders` 로 그려진다. */
export const CONSOLE_ROSTER_BOARDS_BYTES = 262_144;

export function consoleRosterBoards(rows: readonly RosterCommodoreEntry[], taskforces: readonly ConsoleRosterTaskforce[] = []): Pick<ConsoleRosterSummary, "boards" | "taskforces"> {
  const boards: Record<string, ConsoleRosterBoard> = {};
  let bytes = 0;
  for (const { id, board } of rows) {
    if (!board) continue;
    bytes += Buffer.byteLength(JSON.stringify([id, board]), "utf8");
    if (bytes > CONSOLE_ROSTER_BOARDS_BYTES) break;
    boards[id] = board;
  }
  return {
    ...(Object.keys(boards).length > 0 ? { boards } : {}),
    ...(taskforces.length > 0 ? { taskforces: taskforces.slice(0, CONSOLE_ROSTER_MAX_COMMODORES).map((row) => ({ ...row, name: consoleRosterTitle(row.name) || row.id.slice(0, 8), topic: consoleRosterTitle(row.topic) })) } : {}),
  };
}

/** 사령관 머리의 얼굴 — 화면의 `commodoreMongleState` 와 같은 순서다. */
export function consoleRosterFace(phase: string | undefined, decisions: number): ConsoleRosterBoard["face"] {
  if (phase === "error" || phase === "retrying") return "error";
  const state = mongleStateOf({ activity: phase === "turn" ? "running" : "idle", personTurn: decisions > 0 });
  return state === "decision" || state === "running" ? state : "idle";
}

function clampCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, 100_000);
}

/** 아바타 책 한 칸. 범위 밖 베이스는 없는 얼굴(null)로 떨어뜨리고, 깨진 톤은 베이스만 남긴다. */
export function consoleRosterLook(look: ConsoleRosterLook | null | undefined): ConsoleRosterLook | null | undefined {
  if (look === undefined) return undefined;
  if (look === null || !Number.isSafeInteger(look.base) || look.base < 0 || look.base >= 10_000) return null;
  const tone = typeof look.tone === "string" && look.tone.length > 0 && look.tone.length <= 64 && !CONTROL.test(look.tone) ? look.tone : null;
  return { base: look.base, tone };
}

function publishable(source: RosterCommanderSource): ConsoleRosterCommander | null {
  if (source.id.length === 0 || source.id.length > 128 || CONTROL.test(source.id)) return null;
  const title = consoleRosterTitle(source.title);
  if (!title) return null;
  if (source.run !== "working" && source.run !== "waiting" && source.run !== "quiet") return null;
  const total = clampCount(source.total);
  const done = Math.min(clampCount(source.done), total);
  const look = consoleRosterLook(source.look);
  // 옛 화면은 모르는 수행 방식이 하나라도 있으면 이 Console의 명단 전체를 버린다. 항해는 늘어난 칸으로 따로 알린다.
  const voyage = source.executionMode === "voyage";
  const executionMode = !voyage && isExecutionMode(source.executionMode) ? source.executionMode : undefined;
  return { id: source.id, title, done, total, run: source.run, ...(look !== undefined ? { look } : {}), ...(executionMode ? { executionMode } : {}), ...(voyage ? { voyage: true as const } : {}) };
}

/**
 * 사이드바 섹션 배치. 섹션이 하나도 없으면 요약의 세 필드(sections·unsectionedCollapsed·사령관 section)를 모두 빼기 위해 빈 객체를 돌려준다.
 * `collapsed: false` 와 `unsectionedCollapsed: false` 는 검증기가 거절하므로 싣지 않는다.
 */
export function consoleRosterSections(layout: { readonly sections: readonly { readonly id: string; readonly name: string; readonly collapsed: boolean }[]; readonly unsectionedCollapsed: boolean } | undefined): Pick<ConsoleRosterSummary, "sections" | "unsectionedCollapsed"> {
  if (!layout || layout.sections.length === 0) return {};
  const sections: ConsoleRosterSection[] = [];
  for (const section of layout.sections.slice(0, CONSOLE_ROSTER_MAX_SECTIONS)) {
    const name = section.name.replace(CONTROL_ALL, "").trim().slice(0, 80);
    if (!name || section.id.length === 0 || section.id.length > 128 || CONTROL.test(section.id)) continue;
    sections.push({ id: section.id, name, ...(section.collapsed ? { collapsed: true as const } : {}) });
  }
  if (sections.length === 0) return {};
  return { sections, ...(layout.unsectionedCollapsed ? { unsectionedCollapsed: true as const } : {}) };
}

/** 진행 중 지휘관을 고정 정책(답할 것 우선 + 진행률 내림차순)으로 세운다. 요약은 계약 상한까지이고 넘는 수는 `moreCommanders`, `rows` 는 새 화면의 줄이다. */
export function consoleRosterCommanders(
  sources: readonly RosterCommanderSource[],
): { readonly commanders: readonly ConsoleRosterCommander[]; readonly moreCommanders: number; readonly rows: readonly ConsoleRosterRow[]; readonly moreRows: number } {
  const ranked = [...sources].sort(compareSidebarRows).flatMap((source) => {
    const commander = publishable(source);
    return commander ? [{ commander, source }] : [];
  });
  const rows = ranked.flatMap(({ commander: { id, title, done, total, look }, source: { row, executionMode } }): ConsoleRosterRow[] => row ? [{
    id, title, done, total, look: look ?? null, ...(isExecutionMode(executionMode) ? { executionMode } : {}), ...row,
    ...(row.members?.length ? { members: row.members.map((member) => ({ ...member, name: consoleRosterTitle(member.name) || member.id.slice(0, 8), look: consoleRosterLook(member.look) ?? null })) } : {}),
  }] : []);
  return {
    commanders: ranked.slice(0, CONSOLE_ROSTER_MAX_COMMANDERS).map(({ commander }) => commander),
    moreCommanders: Math.max(0, ranked.length - CONSOLE_ROSTER_MAX_COMMANDERS),
    rows: rows.slice(0, CONSOLE_ROSTER_MAX_BOARD_ROWS),
    moreRows: Math.max(0, rows.length - CONSOLE_ROSTER_MAX_BOARD_ROWS),
  };
}
