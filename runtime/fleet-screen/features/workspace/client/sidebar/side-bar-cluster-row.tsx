import { AvatarWorkingSlot, useOwnTurn } from "../avatar-working-slot.js";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { ObjectiveClusterRow, ObjectiveClusterRowGlyph, ObjectiveClusterRowMark } from "../../../objectives/shared/objective-clusters.js";
import { MAX_TITLE } from "@fleet-console/protocol/features/objectives/shared/types";

import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { objectiveRecordMarkLabel, resolveObjectiveActivity, resolveObjectiveMarkVisual, type ObjectiveActivityVisual, type ObjectiveMarkVisual } from "../../../execution/client/objective-activity.js";
import { getIdleArrivalIds } from "../../../execution/client/objective-marks.js";
import { conversationActivityPhrase, useObjectiveMongleActivities } from "../../../execution/client/avatar-activity.js";
import type { ObjectiveRuntimeState } from "../../../execution/shared/client-contract.js";
import type { ObjectiveNotification, ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { sortObjectiveRecordsByOrder } from "../../../../core/client/src/integration/store.js";
import { useInlineRename } from "../../../../core/client/src/integration/use-inline-rename.js";
import { subscribeSideBarObjectiveAction } from "./interaction.js";
import { pointOnText } from "./objective-records-side-bar-hit-test.js";
import { useLongPress } from "../long-press.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { commanderObjectiveId, type ClusterIndex, type ClusterLayout } from "../objective-clusters.js";
import { KeyedAvatar, ObjectiveAvatar, clusterWorkingMembers, mongleStateOfMark } from "../avatars.js";
import { commodoreAvatarKey, objectiveRecordAvatarKey, type MongleActivity, type MongleRole, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { CONVERSATION_ROW_PHRASE } from "./side-bar-row-style.js";
import { ComputerUseStopButton, useObjectiveComputerOperators, useObjectivesToolUse, type ComputerUseOperator, type ObjectiveUseTool } from "../../../computer-use/client/computer-screen-share.js";
import { CaptionBrowserUseGlyph, CaptionComputerUseGlyph } from "../components/caption-actions.js";
import { SidebarToolUseTitle } from "./tool-use-title.js";

/**
 * 묶음 줄 — 플러그인이 `row` 로 선언한 묶음(목표)이 사령관의 지휘관 목록에 서는 한 줄.
 *
 * 뿌리·구성원 Objective 은 이 줄로 접히고, 줄의 글리프는 그중 가장 급한 상태다. 무엇이 검토 대기이고 무엇이 기한을 넘겼는지는
 * 플러그인이 판정해 넘기고, 여기서는 그리기만 진다. 순서는 탭이 고른 정렬이다.
 */


export interface SideBarEntry {
  readonly objectiveRecord: ObjectiveRecord;
  readonly active: boolean;
  readonly notificationCount: number;
  /** 활동 축 — Objective 의 지금 활동. */
  readonly status?: ObjectiveActivityVisual;
  /**
   * 마크 축 — 마크가 그리는 값. 활동과 갈라지는 유일한 값이 "unseen"이다: 사람을 기다리는 줄처럼 앞에 서되 색은 초록(느린
   * 점등)이라, 진짜 대기와 안 본 채 끝난 것이 한 화면에서 구별된다.
   */
  readonly mark?: ObjectiveMarkVisual;
}

/** 사령관 한 명의 Objective 엔트리 — 묶음 줄의 뿌리·접힌 칩이 이 엔트리를 싣는다. */
export function buildTheaterEntries({
  theaterId,
  objectiveRecords,
  objectiveRecordOrder,
  activeObjectiveId,
  objectiveRecordNotifications,
  objectiveRecordRuntime,
}: {
  readonly theaterId: string;
  readonly objectiveRecords: readonly ObjectiveRecord[];
  readonly objectiveRecordOrder: readonly string[];
  readonly activeObjectiveId: string | null;
  readonly objectiveRecordNotifications: Readonly<Record<string, ObjectiveNotification>>;
  readonly objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
}): SideBarEntry[] {
  const idleArrivalIds = getIdleArrivalIds();
  return sortObjectiveRecordsByOrder(
    objectiveRecords.filter((objectiveRecord) => objectiveRecord.commodoreId === theaterId),
    objectiveRecordOrder,
  ).map((objectiveRecord) => {
    const activity = resolveObjectiveActivity(objectiveRecord, objectiveRecordRuntime);
    return {
      objectiveRecord,
      active: activeObjectiveId === objectiveRecord.id,
      notificationCount: objectiveRecordNotifications[objectiveRecord.id] ? 1 : 0,
      status: activity,
      mark: resolveObjectiveMarkVisual({ activity, objectiveId: objectiveRecord.id, idleArrivalIds }),
    };
  });
}

export interface SideBarRowItem {
  readonly layout: ClusterLayout;
  readonly row: ObjectiveClusterRow;
  /** 뿌리 Objective 이 이 Theater 목록에 서 있으면 그 엔트리 — 끌기·메뉴·포커스가 그 Objective 을 탄다. */
  readonly anchor: SideBarEntry | null;
  readonly fold: readonly SideBarEntry[];
}

// 칩 칸과 같은 셈법: 사람을 기다리는 것이 먼저, 끝난 것이 마지막.
const MARK_URGENCY: Record<ObjectiveMarkVisual, number> = { awaiting: 0, unseen: 1, running: 2, idle: 4, ended: 5 };

export function rowGlyphState(item: SideBarRowItem): ObjectiveClusterRowGlyph | ObjectiveMarkVisual {
  if (item.row.glyph) return item.row.glyph;
  let best: ObjectiveMarkVisual | null = null;
  for (const entry of item.fold) {
    const mark = entry.mark ?? entry.status ?? "idle";
    if (best === null || MARK_URGENCY[mark] < MARK_URGENCY[best]) best = mark;
  }
  return best ?? "ended";
}

/**
 * 그 사령관의 묶음 줄 — 줄을 선언한 묶음마다 하나, 뿌리·접힌 Objective 엔트리를 붙여서. 사이드바 그룹 배치와 사령관의 지휘관 목록이
 * 같은 줄을 쓴다.
 */
export function sideBarRowItems(
  entries: readonly SideBarEntry[],
  clusterIndex: ClusterIndex,
  allowedRecordIds: ReadonlySet<string>,
  commodoreId: string,
): SideBarRowItem[] {
  const entryById = new Map(entries.map((entry) => [entry.objectiveRecord.id, entry] as const));
  const owns = (id: string | undefined): boolean => id !== undefined && allowedRecordIds.has(id);
  return clusterIndex.rows
    .filter((layout) => layout.cluster.row !== undefined && (layout.cluster.commodoreId !== undefined ? layout.cluster.commodoreId === commodoreId : (
      owns(layout.cluster.id) || owns(layout.cluster.root) || owns(layout.cluster.avatarObjectiveId)
      || layout.cluster.row.fold.some(owns) || layout.cluster.members.some((member) => owns(member.objectiveId))
    )))
    .map((layout) => {
      const row = layout.cluster.row!;
      const fold = row.fold.flatMap((id) => { const entry = entryById.get(id); return entry ? [entry] : []; });
      const root = layout.cluster.root;
      return { layout, row, anchor: (root !== undefined ? entryById.get(root) : undefined) ?? fold[0] ?? null, fold };
    });
}

// 포매터 생성은 비싸다 — 줄이 다시 그려질 때마다 만들지 않고 언어별로 하나를 쓴다.
const dueFormats = new Map<ConsoleLocale, Intl.DateTimeFormat>();

function formatDue(date: string, locale: ConsoleLocale): string {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  let format = dueFormats.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { month: "short", day: "numeric", weekday: "short" });
    dueFormats.set(locale, format);
  }
  return format.format(parsed);
}

/** 완료 시각(ms)을 그 날의 YYYY-MM-DD 로 — 기한과 같은 셈법으로 적는다. */
function localIsoDate(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/** 완료일의 긴 표기 — 접근 이름이 날짜 자리를 대신 읽는다. 완료 줄이 아니거나 시각이 없으면 null. */
export function clusterRowDoneLabel(row: ObjectiveClusterRow, locale: ConsoleLocale): string | null {
  return row.doneAt !== undefined ? formatDue(localIsoDate(row.doneAt), locale) : null;
}

/** 통합 목록·접힌 레일이 날짜 자리에 적는 날의 긴 표기 — 시작 전은 기한, 완료는 완료일. */
export function clusterRowDateLabel(row: ObjectiveClusterRow, locale: ConsoleLocale): string | null {
  return row.glyph === "done" ? clusterRowDoneLabel(row, locale) : row.due ? formatDue(row.due.date, locale) : null;
}

/** 사령관 아바타·진행 게이지·상태 요약이 있는 지휘관 행. */

/** 대화 중심 화면의 제목 줄 끝에 서는 짧은 기한 — 월/일 숫자만 쓴다(요일은 접근 이름의 긴 표기가 말한다). */
function formatDueShort(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? date : `${parsed.getMonth() + 1}/${parsed.getDate()}`;
}

export interface ClusterRowPresentation {
  readonly state: ObjectiveClusterRowGlyph | ObjectiveMarkVisual;
  readonly avatar: ReactNode;
  readonly activity: MongleActivity | null;
  readonly toolUse: { readonly tool: ObjectiveUseTool; readonly actor: string | null } | null;
}

interface SideBarClusterRowProps {
  /** 다른 Console의 facts. 지역 런타임·아바타 상점을 조회하지 않는다. */
  readonly presentation?: ClusterRowPresentation;
  readonly item: SideBarRowItem;
  /** 뿌리가 선 줄을 누르면 그 지휘관으로 간다 — 사령관의 지휘관 목록은 그룹 대화로 전환한다. */
  readonly onFocus: (objectiveId: string, opener?: HTMLElement) => void;
  /** 미전환 문서의 지연된 화면 열기를 편집 시작 순간 거둔다. */
  readonly onRenameBegin?: () => void;
  readonly selected: boolean;
  /**
   * 우클릭·ContextMenu·Shift+F10·길게 누르기. 데스크톱 목록만 넘긴다.
   * 사이드바 aside 가 빈 영역 우클릭을 새 세션으로 읽으므로, 행은 이벤트를 삼켜야 한다.
   */
  readonly onContextMenu?: (item: SideBarRowItem, anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst?: boolean) => void;
  /**
   * 우측 작업 탭 카드의 행 단추 — 아바타는 지휘관 대화를 여는 단추가 되고, 임무 게이지·분수는 행 본문과 나란한 별도 단추가 되어
   * 임무 팝업을 연다. 없으면 지금 행 그대로다.
   */
  readonly popups?: RowPopups | undefined;
  /**
   * 펼침 글리프(우측 작업 탭 카드) — 행 오른쪽 끝(위임 표식 왼쪽)에 선다. 없으면 기존 aside 그대로다.
   * 글리프는 스스로 초점 자리를 가지므로, 있으면 aside를 장식으로 숨기지 않는다.
   */
  readonly rowGlyphs?: ReactNode | undefined;
  /**
   * 컴팩트 목표 행 — 진행 막대와 보이는 상태 문구를 걷고 이름 앞 상태 칩, 중립 제목, 우측 분수·원형 링으로 표현한다.
   * 기본값은 false이며, 사령관 행(`row.commodore`)에는 적용하지 않는다.
   */
  readonly compactObjective?: boolean;
  /** 인라인 아코디언(사령관 목표 패널)으로 쓸 때의 펼침 상태(`aria-expanded`). */
  readonly expanded?: boolean;
  /** 우측 aside 끝에 덧붙이는 안 읽음 배지·점. */
  readonly trailing?: ReactNode;
}

export type CompactObjectiveTone = "done" | "review" | "stalled" | "awaiting" | "running" | "unseen" | "idle";

/** 컴팩트 목표 행 상태 칩의 시그니처 상태 톤 — 완료·검토·정체·사람 차례·시작 전·입력 대기·새 답·진행 순으로 정한다. */
export function compactObjectiveTone(
  row: Pick<ObjectiveClusterRow, "notes" | "personTurnAt"> | null | undefined,
  state: ObjectiveClusterRowGlyph | ObjectiveMarkVisual,
): CompactObjectiveTone {
  if (state === "done") return "done";
  if (state === "review") return "review";
  if (row?.notes?.some((note) => note.kind === "stalled")) return "stalled";
  if (row?.personTurnAt !== undefined) return "awaiting";
  if (state === "fresh") return "idle";
  if (state === "awaiting") return "awaiting";
  if (state === "unseen") return "unseen";
  return "running";
}

export const COMPACT_STATUS_CHIP_KEY = {
  done: "commanderTab.chip.done",
  review: "commanderTab.chip.review",
  stalled: "commanderTab.chip.stalled",
  awaiting: "commanderTab.chip.awaiting",
  running: "commanderTab.chip.running",
  unseen: "commanderTab.chip.running",
  idle: "commanderTab.chip.idle",
} as const satisfies Record<CompactObjectiveTone, string>;

/** 좌측 사이드바·'@' 멘션·CMD+K가 공유하는 지휘관 상태 칩. */
export function CompactObjectiveStatusChip({ tone, label, title }: {
  readonly tone: CompactObjectiveTone;
  readonly label: string;
  readonly title?: string;
}) {
  return (
    <span
      className="objective-search-section-tag side-bar-cluster-row-status-chip"
      data-compact-tone={tone}
      title={title}
      aria-hidden="true"
    >
      {label}
    </span>
  );
}

export interface RowPopups {
  /** 아바타 단추를 누르면 목표 팝업이 열린다 — 행 본문 선택(지휘관 대화)과 다르다. */
  readonly onAvatar: (opener: HTMLElement) => void;
  readonly onProgress: (opener: HTMLElement) => void;
  readonly avatarLabel: string;
  readonly progressLabel: (done: number, total: number) => string;
}

/**
 * 일하는 줄이 지금 하는 일의 계열 — 지휘관의 계열이 먼저고, 지휘관이 쉬는 동안 구성원만 일하면 그 구성원의 계열이다.
 * 진행 줄과 같은 계열 낱말이 「작업하는 중」 자리에 선다. 지휘관의 공개 축은 구성원 활동을 끌어올려 `background` 가 되므로,
 * 누군가 실제로 하는 일이 있으면 그것을 먼저 말하고 남은 작업만 돌 때에만 `background` 다. 아무도 계열을 싣지 않으면
 * (터미널 세션) null 이다.
 */
export function useClusterRowActivity(item: SideBarRowItem, disabled = false): MongleActivity | null {
  const commanderId = item.anchor?.objectiveRecord?.id ?? item.layout.cluster.root;
  const memberIds = item.layout.cluster.members.filter((member) => !member.pending && member.objectiveId !== commanderId).map((member) => member.objectiveId);
  const activities = useObjectiveMongleActivities(disabled ? [] : [commanderId, ...memberIds]);
  return activities.find((activity) => activity !== null && activity !== "background") ?? activities.find((activity) => activity !== null) ?? null;
}

/** 데스크톱과 폰 지휘관 행이 같은 상태 문구를 읽는다. 일하는 줄은 `activity`(지금 하는 일의 계열)를 낱말로 말한다. */
export function clusterRowSummary(item: SideBarRowItem, locale: ConsoleLocale, t: ReturnType<typeof useT>, activity: MongleActivity | null = null, override?: ObjectiveClusterRowGlyph | ObjectiveMarkVisual) {
  const { row, anchor } = item;
  const state = override ?? rowGlyphState(item);
  // 사령관이 직접 묻는 줄(`commodore`)은 접힌 Objective 도 글리프도 없어 활동 축이 「종료」로 떨어진다 — 그 축 대신 사람의 답을 기다린다고 읽는다.
  const label = row.commodore && !anchor && item.fold.length === 0
    ? t("conversation.row.decision")
    : state === "fresh"
    ? t("sidebar.row.glyph.fresh")
    : state === "review"
      ? t("sidebar.row.glyph.review")
      : state === "done"
        ? t("sidebar.row.glyph.done")
        : objectiveRecordMarkLabel(state);
  // 제목 아래에는 진척 게이지·분모·상태 문구를 한 줄로 둔다.
  // 사람의 차례가 된 까닭은 접근 이름에 남기고, 보이는 줄은 사람의 차례를 말한다.
  const personNote = row.personTurnAt !== undefined && row.personNote ? resolveLocalizedText(row.personNote, locale) : "";
  const conversationLine = (row.personTurnAt !== undefined
    ? t("commanderTab.status.awaiting")
    : state === "review" ? t("commanderTab.status.review")
      : state === "running" ? conversationActivityPhrase(t, activity)
      : state in CONVERSATION_ROW_PHRASE ? t(CONVERSATION_ROW_PHRASE[state as keyof typeof CONVERSATION_ROW_PHRASE]) : label);
  return { state, label, personNote, conversationLine };
}

export function SideBarClusterRow({ item, onFocus, onRenameBegin, selected, onContextMenu, popups, rowGlyphs, presentation, compactObjective = false, expanded, trailing }: SideBarClusterRowProps) {
  const t = useT();
  const locale = useConsoleLocale();
  const { layout, row, anchor } = item;
  const compact = compactObjective && !row.commodore;
  // 지휘관이나 구성원이 브라우저·컴퓨터를 쓰는 동안 상태 줄이 그 도구를 말한다.
  const useIds = presentation ? [] : rowUseIds(item);
  const localToolUse = useObjectivesToolUse(useIds);
  const computerOperators = useObjectiveComputerOperators(useIds);
  const toolUse = presentation ? presentation.toolUse : localToolUse;
  const toolUseLabel = toolUse ? rowToolUseLabel(item, toolUse, t) : null;
  const localActivity = useClusterRowActivity(item, presentation !== undefined);
  const activity = presentation ? presentation.activity : localActivity;
  const { state, label, personNote, conversationLine } = clusterRowSummary(item, locale, t, activity, presentation?.state);
  const compactTone = compact ? compactObjectiveTone(row, state) : null;
  const active = selected;
  // 이름 변경 — 칩과 같은 인라인 편집이다(F2·메뉴·제목 더블클릭). 제목은 플러그인의 것이라 확정은 `row.rename` 이 지고, 선언하지 않은 줄은 편집을 열지 않는다.
  const renameRow = row.rename;
  const rename = useInlineRename({ currentTitle: layout.cluster.title, onBegin: onRenameBegin, onCommit: (next) => renameRow?.(next) });
  // 메뉴의 「이름 바꾸기」가 여는 통로 — 뿌리가 선 줄은 그 Objective id, 뿌리 없는 줄(시작 전 목표)은 줄 id 로 듣는다.
  const actionId = anchor?.objectiveRecord?.id ?? layout.cluster.id;
  useEffect(() => {
    if (!renameRow) return undefined;
    return subscribeSideBarObjectiveAction((request) => {
      if (request.objectiveId !== actionId || request.action !== "rename") return false;
      if (rowRef.current?.closest("[inert]")) return false;
      rename.begin();
      return true;
    });
  }, [renameRow, actionId, rename]);
  const renameInput = (
    <input
      className="side-bar-chip-rename-input side-bar-cluster-row-rename-input"
      ref={rename.inputRef}
      value={rename.draftTitle}
      maxLength={MAX_TITLE}
      aria-label={t("sidebar.chip.renameAria", { title: layout.cluster.title })}
      onChange={(e) => rename.setDraftTitle(e.target.value)}
      onKeyDown={(e) => { e.stopPropagation(); rename.handleKeyDown(e); }}
      onKeyUp={(e) => e.stopPropagation()}
      onBlur={rename.handleBlur}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
  const meta: { readonly key: string; readonly text: string; readonly tone?: "req" | "late" | "from" | "accent" | "warn"; readonly prov?: true; readonly hideLead?: boolean }[] = [];
  if (personNote) meta.push({ key: "req-note", text: personNote });
  if (row.progress && row.progress.total > 0) meta.push({ key: "progress", text: `${row.progress.done}/${row.progress.total}` });
  if (row.due) meta.push({ key: "due", text: formatDue(row.due.date, locale), ...(row.due.overdue ? { tone: "late" as const } : {}) });
  const doneLabel = clusterRowDoneLabel(row, locale);
  if (doneLabel) meta.push({ key: "done-at", text: doneLabel });
  if (row.followup) meta.push({ key: "from", text: row.followup.originTitle ? t("sidebar.row.followupOf", { title: row.followup.originTitle }) : t("sidebar.row.followup"), tone: "from" });
  row.provenance?.forEach((part, index) => {
    const text = resolveLocalizedText(part.text, locale);
    if (text) meta.push({ key: `prov-${index}`, text, prov: true, ...(part.tone ? { tone: part.tone } : {}) });
  });
  row.notes?.forEach((note, index) => {
    const text = resolveLocalizedText(note.text, locale);
    if (text) meta.push({ key: `note-${index}`, text, hideLead: compact && note.kind === "stalled", ...(note.tone ? { tone: note.tone } : {}) });
  });
  // 제목 끝에는 짧은 기한·주의 메모, 둘째 줄에는 게이지·분모·상태가 선다. 나머지 메타는 접근 이름이 보존한다.
  // 통합 목록의 줄은 기한이 날짜 자리에 서므로 제목 끝에 다시 적지 않는다.
  const progress = row.progress && row.progress.total > 0 ? row.progress : null;
  const headMeta = meta.flatMap((part) => (
    part.key === "due" && row.due ? [{ ...part, text: formatDueShort(row.due.date) }]
      : !part.hideLead && part.key.startsWith("note-") && part.tone === "warn" ? [part]
        : []
  ));
  const rowRef = useRef<HTMLLIElement | null>(null);
  const pointerTypeRef = useRef("mouse");
  const returnFocus = () => rowRef.current?.querySelector<HTMLElement>(".side-bar-cluster-row-main") ?? rowRef.current;
  // 우클릭은 커서 자리, 키와 길게 누르기는 행 아래. 사령관 머리와 같다.
  const longPress = useLongPress<HTMLLIElement>((row) => {
    onContextMenu?.(item, row.getBoundingClientRect(), returnFocus());
  });
  const openAtCursor = (event: MouseEvent<HTMLLIElement>) => {
    if (!onContextMenu) return;
    event.preventDefault();
    event.stopPropagation();
    if (longPress.claimContextMenu(event)) return;
    onContextMenu(item, new DOMRect(event.clientX, event.clientY, 0, 0), returnFocus());
  };
  const openFromKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!onContextMenu) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    onContextMenu(item, event.currentTarget.getBoundingClientRect(), event.currentTarget, true);
  };
  // 목표 줄은 세션 유무와 무관하게 그 대화로 간다. 목표가 아닌 사령관 질문만 기존 질문 카드를 연다.
  const open = (event?: MouseEvent<HTMLButtonElement>) => {
    const objectiveId = commanderObjectiveId(layout.cluster);
    if (objectiveId === null) { layout.cluster.open?.(); return; }
    const fromPointer = (event?.detail ?? 0) > 0;
    returnFocus()?.focus({ preventScroll: true, ...(fromPointer ? { focusVisible: false } : {}) });
    onFocus(objectiveId, rowRef.current ?? undefined);
  };
  // 제목 글자 위 더블클릭은 이름 변경이다 — 제목 칸은 줄 폭으로 늘어나 있으므로 글자 자리로 판정한다. 이름 변경이면 dblclick 이
  // 버튼까지 번지지 않게 여기서 멈춘다. 터치의 더블 탭은 이름 변경으로 읽지 않는다.
  const renameOnTitleDoubleClick = renameRow
    ? (event: MouseEvent<HTMLSpanElement>) => {
      if (pointerTypeRef.current === "touch" || !pointOnText(event.currentTarget, event.clientX, event.clientY)) return;
      event.stopPropagation();
      rename.begin();
    }
    : undefined;
  const handleTitleMouseDown = (event: MouseEvent<HTMLSpanElement>) => {
    if (event.button === 0 && pointerTypeRef.current !== "touch") event.preventDefault();
  };
  const titleNode = compact ? (
    <span className="side-bar-cluster-row-title-slot">
      <SidebarToolUseTitle
        text={layout.cluster.title}
        toolUsing={toolUse !== null}
        titleClassName="side-bar-cluster-row-title"
        onMouseDown={handleTitleMouseDown}
        onDoubleClick={renameOnTitleDoubleClick}
      />
    </span>
  ) : <span className="side-bar-cluster-row-title" onMouseDown={handleTitleMouseDown} onDoubleClick={renameOnTitleDoubleClick}>{layout.cluster.title}</span>;
  const hasProgressButton = !!popups && !!progress;
  const compactProgress = compact && progress ? (
    hasProgressButton ? (
      <button
        type="button"
        className="side-bar-cluster-row-progress"
        aria-label={popups.progressLabel(progress.done, progress.total)}
        aria-haspopup="dialog"
        onClick={(event: MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); popups.onProgress(event.currentTarget); }}
      >
        <ClusterRowProgressRing progress={progress} />
      </button>
    ) : (
      <span className="side-bar-cluster-row-progress-static" aria-hidden="true">
        <ClusterRowProgressRing progress={progress} />
      </span>
    )
  ) : null;
  const statusLine = compact ? null : (
    <span className="side-bar-cluster-row-line" aria-hidden={hasProgressButton ? undefined : true}>
      {hasProgressButton ? (
        <button
          type="button"
          className="side-bar-cluster-row-progress"
          aria-label={popups.progressLabel(progress.done, progress.total)}
          aria-haspopup="dialog"
          onClick={(event: MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); popups.onProgress(event.currentTarget); }}
        >
          <ClusterRowProgress progress={progress} />
        </button>
      ) : popups ? null : <ClusterRowProgress progress={progress} />}
      <span className="side-bar-cluster-row-swap" aria-hidden="true">
        <span className={["side-bar-chip-preview side-bar-cluster-row-preview", `is-${row.personTurnAt !== undefined ? "awaiting" : state}`].filter(Boolean).join(" ")}>{conversationLine}</span>
        <RowToolUse tool={toolUse?.tool ?? null} label={toolUseLabel} />
      </span>
    </span>
  );
  const renameLimitReached = rename.renaming && rename.draftTitle.length >= MAX_TITLE;
  const compactStatusChip = compactTone ? (
    <CompactObjectiveStatusChip
      tone={compactTone}
      label={t(COMPACT_STATUS_CHIP_KEY[compactTone])}
      title={compactTone === "unseen" ? conversationLine : undefined}
    />
  ) : null;
  const mainContent = <>
    <span className="side-bar-cluster-row-head">
      {rename.renaming ? renameInput : <>{compactStatusChip}{titleNode}</>}
      {headMeta.map((part) => <span key={part.key} className={["side-bar-cluster-row-lead", part.tone ? `is-${part.tone}` : ""].filter(Boolean).join(" ")} aria-hidden="true">{part.text}</span>)}
    </span>
    {renameLimitReached ? <span className="side-bar-cluster-row-rename-hint" role="status">{t("sidebar.chip.renameLimit", { max: MAX_TITLE })}</span> : null}
    {compact || hasProgressButton ? null : statusLine}
  </>;
  // 편집 입력은 버튼의 자식이 아니다. 두 번째 클릭의 기본 포커스 동작이 막 연 입력을 blur/확정하지 않게 한다.
  const mainButton = rename.renaming ? <div className="side-bar-cluster-row-main">{mainContent}</div> : (
    <button
      type="button"
      className="side-bar-cluster-row-main"
      aria-current={active ? "true" : undefined}
      aria-expanded={expanded}
      aria-haspopup={onContextMenu ? "menu" : undefined}
      aria-label={[
        layout.cluster.title,
        label,
        compact && conversationLine && conversationLine !== label ? conversationLine : "",
        toolUseLabel ?? "",
        ...meta.map((part) => part.text),
        row.mark && !row.mark.toggle ? resolveLocalizedText(row.mark.label, locale) : "",
      ].filter(Boolean).join(", ")}
      onClick={open}
      onKeyDown={(event) => {
        openFromKey(event);
        if (event.defaultPrevented) return;
        if (renameRow && event.key === "F2") {
          event.preventDefault();
          rename.begin();
        }
      }}
    >
      {mainContent}
    </button>
  );
  return (
    <li
      ref={rowRef}
      className={[
        "side-bar-cluster-row",
        toolUse ? "is-tool-using" : "",
        active ? "side-bar-cluster-row--active" : "",
        "side-bar-cluster-row--conversation",
        compact ? "side-bar-cluster-row--compact-objective" : "",
      ].filter(Boolean).join(" ")}
      data-cluster-row-id={layout.cluster.id}
      {...(compactTone ? { "data-compact-tone": compactTone } : {})}
      {...(anchor ? { "data-side-bar-chip-id": anchor.objectiveRecord.id } : {})}
      onContextMenu={onContextMenu ? openAtCursor : undefined}
      onPointerDown={(event) => {
        pointerTypeRef.current = event.pointerType;
        if (onContextMenu) longPress.onPointerDown(event);
      }}
      onPointerMove={onContextMenu ? longPress.onPointerMove : undefined}
      onPointerUp={onContextMenu ? longPress.onPointerUp : undefined}
      onPointerCancel={onContextMenu ? longPress.onPointerCancel : undefined}
    >
      {popups ? (
        <button
          type="button"
          className="side-bar-cluster-row-glyph is-actionable"
          aria-label={popups.avatarLabel}
          onClick={(event: MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); popups.onAvatar(event.currentTarget); }}
        >
          {presentation?.avatar ?? <ClusterRowAvatar item={item} rowState={state} label={label} decorative />}
        </button>
      ) : state === "review" && row.review ? (
        <button
          type="button"
          className="side-bar-cluster-row-glyph is-actionable"
          aria-label={label}
          title={label}
          onClick={(event: MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); row.review!(locale); }}
        >
          {presentation?.avatar ?? <ClusterRowAvatar item={item} rowState={state} label={label} decorative />}
        </button>
      ) : (
        <span className="side-bar-cluster-row-glyph">
          {presentation?.avatar ?? <ClusterRowAvatar item={item} rowState={state} label={label} />}
        </span>
      )}
      {/* 본문과 상태 줄은 같은 두 행을 공유한다. 임무 단추는 본문 밖에서 상태 문구 바로 뒤에 선다. */}
      {!compact && hasProgressButton ? <div className="workspace-cluster-row-body">{mainButton}{statusLine}</div> : mainButton}
      {/* 표식이 토글이면 칸 안에 버튼이 서므로 칸 전체를 숨기지 않는다 — 장식인 표식만 숨긴다.
          행 글리프(우측 카드)·컴팩트 임무 단추가 있으면 그 안에 초점 자리가 있으므로 칸을 숨기지 않는다. */}
      <span className="side-bar-cluster-row-aside" {...(row.mark?.toggle || rowGlyphs || trailing || computerOperators.length > 0 || (compact && hasProgressButton) ? {} : { "aria-hidden": true })}>
        {/* rowGlyphs는 :hover/:focus-within에서 display:none→inline-flex로 폭이 늘어난다. 링·개별 중지 버튼을 뒤에 두어야 클릭 중 가로 이동하지 않는다. */}
        {rowGlyphs}
        {compactProgress}
        {computerOperators.map((operator) => {
          const target = operatorTargetLabel(item, operator, t);
          return <ComputerUseStopButton key={operator.id} operatorId={operator.id} target={target} {...(computerOperators.length > 1 ? { prefix: target } : {})} />;
        })}
        {row.mark ? (row.mark.toggle ? <ClusterRowMarkToggle mark={row.mark} toggle={row.mark.toggle} /> : <ClusterRowMark mark={row.mark} />) : null}
        {trailing}
      </span>
    </li>
  );
}

/** 줄이 대신하는 Objective — 뿌리(지휘관)와 구성원. 자리표시 구성원은 아직 세션이 없다. */
export function rowUseIds(item: SideBarRowItem): readonly string[] {
  const { layout, anchor, row } = item;
  const ids = [
    anchor?.objectiveRecord.id,
    layout.cluster.root,
    ...row.fold,
    ...layout.cluster.members.filter((member) => !member.pending).map((member) => member.objectiveId),
  ].filter((id): id is string => typeof id === "string" && id.length > 0);
  return [...new Set(ids)];
}

const ROW_TOOL_USE_KEY = { browser: "sidebar.row.use.browser", computer: "sidebar.row.use.computer" } as const;

function operatorMemberName(item: SideBarRowItem, actor: string): string | null {
  const rootIds = new Set([item.anchor?.objectiveRecord.id, item.layout.cluster.root]);
  if (rootIds.has(actor)) return null;
  const member = item.layout.cluster.members.find((entry) => entry.objectiveId === actor);
  return member ? (member.name ?? member.label) : null;
}

function operatorTargetLabel(item: SideBarRowItem, operator: ComputerUseOperator, t: ReturnType<typeof useT>): string {
  const memberName = operatorMemberName(item, operator.actor);
  const appsText = operator.apps.join(", ");
  if (memberName && appsText) return `${memberName} · ${appsText}`;
  if (memberName) return memberName;
  if (appsText) return appsText;
  return item.layout.cluster.title || t("sidebar.row.use.computer");
}

function operatorRowLabel(item: SideBarRowItem, operator: ComputerUseOperator, t: ReturnType<typeof useT>): string {
  const phrase = t("sidebar.row.use.computer");
  const memberName = operatorMemberName(item, operator.actor);
  const appsText = operator.apps.join(", ");
  if (memberName && appsText) return `${memberName} · ${appsText}`;
  if (memberName) return t("sidebar.row.use.byMember", { member: memberName, use: phrase });
  if (appsText) return `${phrase} · ${appsText}`;
  return phrase;
}

/** 쓰는 이가 구성원이면 그 이름을 앞에 단다. 지휘관 자신이면 도구만 말한다. 점유 앱이 있으면 함께 적는다. */
export function rowToolUseLabel(
  item: SideBarRowItem,
  use: { readonly tool: ObjectiveUseTool; readonly actor: string | null; readonly operators?: readonly ComputerUseOperator[] },
  t: ReturnType<typeof useT>,
): string {
  if (use.tool === "computer" && use.operators && use.operators.length > 0) {
    return use.operators.map((operator) => operatorRowLabel(item, operator, t)).join(", ");
  }
  const phrase = t(ROW_TOOL_USE_KEY[use.tool]);
  const memberName = use.actor !== null ? operatorMemberName(item, use.actor) : null;
  return memberName ? t("sidebar.row.use.byMember", { member: memberName, use: phrase }) : phrase;
}

/** 나감 페이드(--duration-fast 140ms)가 끝난 뒤 걷는다. */
const ROW_TOOL_USE_LEAVE_MS = 160;

/**
 * 도구 사용 문구 — 상태 줄 자리에 글리프와 문구로 서고, 문구 위로 명도 물결이 지나간다. 끝나면 페이드하고 걷힌다.
 * 물결은 밝은 사본을 비추는 창이 transform 으로만 지나가고 사본은 반대로 움직여 제자리에 선다(conversation.css).
 */
function RowToolUse({ tool, label }: { readonly tool: ObjectiveUseTool | null; readonly label: string | null }) {
  const live = tool !== null && label !== null ? { tool, label } : null;
  const [shown, setShown] = useState(live);
  useEffect(() => {
    if (tool !== null && label !== null) { setShown({ tool, label }); return undefined; }
    const timer = setTimeout(() => setShown(null), ROW_TOOL_USE_LEAVE_MS);
    return () => clearTimeout(timer);
  }, [tool, label]);
  const current = live ?? shown;
  if (!current) return null;
  const glyph = current.tool === "browser" ? <CaptionBrowserUseGlyph /> : <CaptionComputerUseGlyph />;
  return (
    <span className={`side-bar-cluster-row-use is-${current.tool}${live ? "" : " is-leaving"}`}>
      <span className="side-bar-cluster-row-use-glyph">{glyph}</span>
      <span className="side-bar-cluster-row-use-text">
        {current.label}
        <span className="side-bar-cluster-row-use-crest"><span>{current.label}</span></span>
      </span>
    </span>
  );
}

/** 두 줄 행의 진척 — 두 화면이 같은 게이지와 분수를 쓴다. */
export function ClusterRowProgress({ progress }: { readonly progress: ObjectiveClusterRow["progress"] | null }) {
  if (!progress || progress.total <= 0) return null;
  return <>
    <span className={`side-bar-cluster-row-gauge${progress.done >= progress.total ? " is-complete" : ""}`}><span style={{ width: `${Math.max(0, Math.min(100, progress.done / progress.total * 100))}%` }} /></span>
    <span className="side-bar-cluster-row-fraction">{progress.done}/{progress.total}</span>
  </>;
}

const COMPACT_RING_RADIUS = 7.5;
const COMPACT_RING_CIRCUMFERENCE = 2 * Math.PI * COMPACT_RING_RADIUS;

/** 컴팩트 목표 행의 우측 완료/전체 분수와 원형 진행 링 — 분수를 링 왼쪽에 두어 자릿수가 달라도 링 열을 맞춘다. */
export function ClusterRowProgressRing({ progress }: { readonly progress: ObjectiveClusterRow["progress"] | null }) {
  if (!progress || progress.total <= 0) return null;
  const ratio = Math.max(0, Math.min(1, progress.done / progress.total));
  const complete = progress.done >= progress.total;
  const offset = COMPACT_RING_CIRCUMFERENCE * (1 - ratio);
  return <>
    <span className="side-bar-cluster-row-fraction">{progress.done}/{progress.total}</span>
    <span
      className={`side-bar-cluster-row-ring${complete ? " is-complete" : ""}`}
      aria-hidden="true"
    >
      <svg className="side-bar-cluster-row-ring-svg" viewBox="0 0 20 20">
        <circle
          className="side-bar-cluster-row-ring-track"
          cx="10"
          cy="10"
          r={COMPACT_RING_RADIUS}
          strokeWidth="2.1"
        />
        {ratio > 0 ? (
          <circle
            className="side-bar-cluster-row-ring-arc"
            cx="10"
            cy="10"
            r={COMPACT_RING_RADIUS}
            strokeWidth="2.2"
            strokeDasharray={COMPACT_RING_CIRCUMFERENCE.toFixed(2)}
            strokeDashoffset={offset.toFixed(2)}
          />
        ) : null}
      </svg>
    </span>
  </>;
}

const HEADER_WORKING_STATES: ReadonlySet<MongleState> = new Set(["running", "awaiting", "unseen"]);

export interface ClusterAvatarMiniInput {
  readonly id: string;
  readonly avatarKey: string;
  readonly state: MongleState;
  readonly activityObjectiveId?: string | null;
}

export interface ClusterRowAvatarSidebarProps {
  readonly variant?: "sidebar";
  readonly item: SideBarRowItem;
  readonly rowState: ObjectiveClusterRowGlyph | ObjectiveMarkVisual;
  readonly label: string;
  readonly decorative?: boolean;
  readonly size?: number;
}

export interface ClusterRowAvatarHeaderProps {
  readonly variant: "header";
  readonly lead: {
    readonly key: string;
    readonly role: MongleRole;
    readonly state: MongleState;
    readonly label: string;
    readonly activityObjectiveId?: string | null;
    readonly figure?: boolean;
  };
  readonly members: readonly ClusterAvatarMiniInput[];
  readonly decorative?: boolean;
  readonly size?: number;
}

export type ClusterRowAvatarProps = ClusterRowAvatarSidebarProps | ClusterRowAvatarHeaderProps;

function ClusterAvatarComposite({ full, placement, leadNode, miniNodes }: {
  readonly full: number;
  readonly placement: "sidebar" | "header";
  readonly leadNode: ReactNode;
  readonly miniNodes: readonly ReactNode[];
}) {
  if (miniNodes.length === 0) return <>{leadNode}</>;
  return (
    <span
      className={`side-bar-cluster-avatars${placement === "header" ? " is-header" : ""}`}
      style={{ width: full, height: full }}
    >
      {leadNode}
      <span className="side-bar-cluster-avatars-minis" aria-hidden="true">
        {miniNodes}
      </span>
    </span>
  );
}

function ClusterRowAvatarSidebar({ item, rowState, label, decorative = false, size: full = 30 }: ClusterRowAvatarSidebarProps) {
  const { row, anchor, layout } = item;
  // 지휘관의 얼굴은 다른 표면과 같은 기준(`mongleStateOf`)을 지난다 — 줄의 글리프는 시작 전·검토 대기·완료라는 사실로,
  // 활동은 뿌리 칩의 표식(구성원 활동을 끌어올린 공개 축, 안 본 답 포함)으로 넘긴다. 뿌리가 없으면 줄의 가장 급한 표식이다.
  const commanderState: MongleState = mongleStateOfMark(anchor ? anchor.mark ?? anchor.status : row.glyph ? undefined : rowState as ObjectiveMarkVisual, {
    session: row.glyph !== "fresh",
    awaitingReview: row.glyph === "review",
    personTurn: row.personTurnAt !== undefined,
    workDone: row.glyph === "done",
  });
  // 미니는 그 줄 지휘관의 실제 구성원만 — `fold` 에는 뿌리(지휘관) 자신이 함께 들 수 있고 구성원은 사이드바 목록에 없을 수 있으므로,
  // 묶음의 구성원 목록에서 뿌리를 빼고 상태는 사이드바 표식(있으면)과 런타임 활동에서 읽는다. 구성원이 없는 줄(단독 Objective)은
  // 미니 없이 제 크기로 선다.
  const { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime } = useConsoleState();
  const foldMarks = new Map(item.fold.map((entry) => [entry.objectiveRecord.id, entry.mark ?? entry.status ?? "idle"] as const));
  const working = clusterWorkingMembers(layout.cluster, anchor?.objectiveRecord?.id ?? layout.cluster.root, { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime }, foldMarks);
  // 폰도 같은 얼굴·구성원을 쓰되 행 크기에 맞춰 키운다.
  const size = working.length > 0 ? Math.round(full * 26 / 30) : full;
  // 사령관이 직접 묻는 줄은 그 Theater 사령관의 얼굴로 선다 — 지휘관 묶음이 아니다.
  const commander = row.commodore && !anchor && layout.cluster.commodoreId
    ? <KeyedAvatar avatarKey={commodoreAvatarKey(layout.cluster.commodoreId)} role="commodore" state={commanderState} size={size} label={label} decorative={decorative} />
    : anchor
    ? <ObjectiveAvatar objectiveRecord={anchor.objectiveRecord} role="commander" state={commanderState} size={size} label={label} decorative={decorative} />
    : <KeyedAvatar avatarKey={objectiveRecordAvatarKey(layout.cluster.root ?? layout.cluster.avatarObjectiveId ?? layout.cluster.id)} role="commander" state={commanderState} activityObjectiveId={layout.cluster.root} size={size} label={label} decorative={decorative} />;
  const ownTurn = useOwnTurn(layout.cluster.root ?? layout.cluster.avatarObjectiveId ?? anchor?.objectiveRecord.id);
  const composite = (
    <ClusterAvatarComposite
      full={full}
      placement="sidebar"
      leadNode={commander}
      miniNodes={working.map((entry) => (
        <span key={entry.objectiveRecord.id} className="side-bar-cluster-avatars-mini">
          <ObjectiveAvatar objectiveRecord={entry.objectiveRecord} role="member" state={mongleStateOfMark(entry.mark)} size={14} label="" decorative />
        </span>
      ))}
    />
  );
  if (full !== 30 || row.commodore) return composite;
  return <AvatarWorkingSlot size={full} working={ownTurn}>{composite}</AvatarWorkingSlot>;
}

function ClusterRowAvatarHeader({ lead, members, decorative = true, size: full = 80 }: ClusterRowAvatarHeaderProps) {
  // 상단 부유 헤더에서는 작업 중 구성원을 우선하되 유휴 구성원까지 포함해 최대 3명을 보여 2/7/15명 묶음을 표현한다.
  const prioritized = [
    ...members.filter((member) => HEADER_WORKING_STATES.has(member.state)),
    ...members.filter((member) => !HEADER_WORKING_STATES.has(member.state)),
  ].slice(0, 3);
  const leadSize = prioritized.length > 0 ? Math.round(full * 26 / 30) : full;
  const miniSize = Math.round(full * 14 / 30);
  const leadNode = (
    <KeyedAvatar
      avatarKey={lead.key}
      role={lead.role}
      state={lead.state}
      activityObjectiveId={lead.activityObjectiveId}
      size={leadSize}
      label={lead.label}
      decorative={decorative}
      figure={lead.figure}
    />
  );
  return (
    <ClusterAvatarComposite
      full={full}
      placement="header"
      leadNode={leadNode}
      miniNodes={prioritized.map((member) => (
        <span key={member.id} className="side-bar-cluster-avatars-mini">
          <KeyedAvatar
            avatarKey={member.avatarKey}
            role="member"
            state={member.state}
            activityObjectiveId={member.activityObjectiveId}
            size={miniSize}
            label=""
            decorative
          />
        </span>
      ))}
    />
  );
}

/**
 * 줄 앞 표식 및 상단 부유 아바타 공용 컴포넌트 — 지휘관 아바타와 구성원 미니 최대 셋을 한 규격(지휘관 86.67%, 미니 46.67%)으로 그린다.
 * 사이드바는 지금 일하는(진행·부름·안 본 답) 구성원만 표시하고, 상단 부유 헤더(`variant="header"`)는 작업 중 구성원을 우선해 유휴 포함 최대 3명을 표시한다.
 */
export function ClusterRowAvatar(props: ClusterRowAvatarProps) {
  if (props.variant === "header") return <ClusterRowAvatarHeader {...props} />;
  return <ClusterRowAvatarSidebar {...props} />;
}

/**
 * 줄 오른쪽 끝의 표식 — 플러그인이 정한 맡은 이가 다루는 줄. 켬·끔은 맡은 이가 돌고 있는지(스위치)이고, 맡은 이의 줄에 머무는
 * 동안은 같은 표식들이 함께 밝아진다. 플러그인이 맡은 이의 글리프를 주면 그 모양을 같은 잉크 규칙으로 칠하고, 없으면 사각을
 * 그린다. 뜻은 줄의 접근 이름이 말하므로 여기서는 제목만 단다. 「확인 필요」 목록의 줄도 같은 표식을 쓴다.
 */
export function ClusterRowMark({ mark, decorative = true }: { readonly mark: ObjectiveClusterRowMark; readonly decorative?: boolean }) {
  const locale = useConsoleLocale();
  const label = resolveLocalizedText(mark.label, locale);
  const glyph = mark.renderGlyph?.();
  const className = ["side-bar-cluster-row-mark", glyph ? "has-glyph" : "", `is-${mark.square}`, mark.emphasized ? "is-emphasized" : ""].filter(Boolean).join(" ");
  // 누르는 표식의 라벨은 그 누름을 안내한다 — 누를 수 없는 장식으로 설 때는 제목을 달지 않는다.
  return <i className={className} {...(mark.toggle ? {} : { title: label })} {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label })}>{glyph}</i>;
}

/**
 * 누르는 표식 — 표식 자체가 맡김 스위치다(줄 본문 다음의 초점 자리). 켬·끔은 `aria-pressed` 가 말하고 접근 이름은 바뀌지 않는다.
 * 꺼진 표식은 줄에 올리거나 초점이 올 때만 보인다(터치는 흐리게 늘). 줄은 누르는 순간 끌기를 시작하므로 여기서 막고, 누르고 있는
 * Enter·Space 의 반복 입력과 더블클릭의 둘째 클릭은 받지 않는다 — 한 번 누름이 한 번 바꿈이다.
 */
function ClusterRowMarkToggle({ mark, toggle }: { readonly mark: ObjectiveClusterRowMark; readonly toggle: NonNullable<ObjectiveClusterRowMark["toggle"]> }) {
  const locale = useConsoleLocale();
  const glyph = mark.renderGlyph?.();
  const className = ["side-bar-cluster-row-mark", glyph ? "has-glyph" : "", toggle.pressed ? `is-${mark.square}` : "is-off", toggle.pressed && mark.emphasized ? "is-emphasized" : ""].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      className={`side-bar-cluster-row-mark-toggle${toggle.pressed ? " is-pressed" : ""}`}
      aria-pressed={toggle.pressed}
      aria-label={resolveLocalizedText(toggle.label, locale)}
      title={resolveLocalizedText(mark.label, locale)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.detail > 1) return;
        toggle.onToggle(locale);
      }}
      onKeyDown={(event) => {
        // 상위 키 처리기가 버튼의 기본 활성화를 취소하지 않게 한다(시작 전 묶음 버튼과 같은 규칙).
        if (event.code === "Space") event.stopPropagation();
        if ((event.key === "Enter" || event.key === " ") && event.repeat) event.preventDefault();
      }}
    >
      <i className={className} aria-hidden="true">{glyph}</i>
    </button>
  );
}
