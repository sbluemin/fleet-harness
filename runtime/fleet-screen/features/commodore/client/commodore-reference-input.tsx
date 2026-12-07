import { MenuCheckGlyph } from "@fleet-console/ui/react";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CompositionEvent, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import type { AgentChatReferenceHost } from "../../execution/shared/chat-renderer.js";
import { ComposerDeck, ComposerDeckEmpty, ComposerDeckGroup, ComposerMentionRow, composerDeckActiveIndex, composerDeckKeyDown } from "../../execution/client/composer-primitives/deck.js";
import { MENTION_CHIP_CLASS, MENTION_CHIP_MARK_CLASS, MENTION_CHIP_REMOVE_CLASS, mentionChipElement, mentionChipHtml, type MentionChipMarkup } from "../../execution/client/composer-primitives/mention-chip.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { Translate } from "@fleet-console/i18n";

import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { useT as useCoreT } from "../../../core/client/src/i18n/index.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import { useClusterIndex } from "../../workspace/client/objective-clusters.js";
import { ClusterRowProgressRing, COMPACT_STATUS_CHIP_KEY, CompactObjectiveStatusChip, compactObjectiveTone } from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import type { CommodoreObjectiveIndex } from "./commodore-chat.js";
import type { CommodoreMessageKey } from "./i18n/index.js";
import { goToObjective } from "./board.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { useCommodoreList, commodoreSectionLabel } from "./commodore-list.js";
import { openCommodoreConversation } from "./commodore-conversation-nav.js";
import { openCommodoreMobile } from "./commodore-state.js";
import { findFinishedObjective, finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, readTheater, subscribeFinishedObjectivesStore, useObjectiveTheater, renderObjectiveAvatar } from "./board.js";

type T = Translate<CommodoreMessageKey>;

/**
 * 사령관 입력의 '@' 참조 — 다른 사령관과 지휘관(목표)을 본문 인라인 토큰으로 고른다.
 *
 * 고른 참조는 본문의 그 자리에 원자 토큰(작은 아바타 + 이름)으로 박힌다. 받는 이는 그대로 현재 사령관이고, 다른 사령관에게는 그가 대신 전한다.
 * 값은 평문 + 참조 목록이다 — 본문은 토큰 자리마다 표식 글자(SDK `CONVERSATION_REFERENCE_MARK`, U+FFFC) 하나를 싣고, 목록은 그 순서다.
 * 사람이 친 글자·붙여넣은 글자에서는 표식 글자를 지우므로 표식은 토큰에서만 나온다. 서버는 표식 수와 참조 수의 짝, 각 목표가 같은
 * Theater 의 실재 목표인지를 다시 검증한다(권위는 서버다).
 *
 * 입력은 contenteditable 이다 — textarea 는 문장 속 토큰을 품지 못한다. 그래서 브라우저가 고르는 편집 모양을 좁힌다: 붙여넣기·끌어
 * 놓기는 평문만, 서식 명령은 받지 않고, 문단 나눔은 줄바꿈(`<br>`) 하나로 바꾼다. 토큰은 `contenteditable=false` 라 커서가 안에 들지
 * 않고(누르면 커서가 가까운 쪽 끝에 선다), 토큰 바로 뒤(앞)의 Backspace(Delete)와 토큰의 ✕는 토큰을 통째로 지운다. 토큰을 넣고 지우는 일은
 * 편집 명령(`execCommand`)으로 해서 브라우저의 실행 취소 기록에 함께 든다 — 기록 밖에서 DOM 을 고치면 실행 취소가 지난 DOM 과 섞여 같은
 * 토큰이 둘 서기도 한다. 그래도 어떤 경로로든 같은 지휘관이 두 번이거나 상한을 넘는 토큰이 서면 값을 내기 전에 뒤의 것을 걷어 낸다
 * (서버가 거절할 값을 사람에게 보내게 두지 않는다). DOM 이 값의 원본이고, 바깥 값이 우리가 낸 값과 다를 때만
 * (보낸 뒤 비우기·초안 복원) DOM 을 다시 세운다 — 조합 중인 글자와 커서를 건드리지 않기 위해서다.
 *
 * '@' 는 채팅 컴포저 덱(`composer-deck.ts` readAgentToken)과 같은 규칙으로 깬다: 문두나 공백(토큰·줄바꿈 뒤 포함) 뒤의 '@' 이고, 커서까지
 * 공백·'@' 가 섞이면 눕는다. 목록은 네 컴포저가 같이 쓰는 SDK 덱(`ComposerDeck`, 묶음 머리 옆 구분선)이고, 후보는 보드에 선 같은 Theater 의
 * 목표다 — 「진행 중」 → 「시작 전」 → 「완료됨」 묶음이며 보관함(완료로 보관된 목표)은 서지 않는다. 질의로 좁힌다. 한 메시지의 참조는
 * 셋까지이고, 이미 붙은 지휘관은 다시 붙지 않는다(그 행은 흐리게 서고 방향키가 건너뛴다).
 */

/** 한 메시지의 참조 상한 — 서버 `MAX_COMMODORE_REFERENCES` 와 같은 값이다(서버가 넘는 요청을 거절한다). */
export const MAX_COMMODORE_REFERENCES = 3;
/** 목록이 한 번에 세우는 행 — 완료까지 전부 싣되 질의 없이 수백 줄을 그리지 않는다. 나머지는 질의로 찾는다. */
const MAX_ROWS = 40;

export interface CommodoreReference {
  readonly id: string;
  readonly title: string;
  readonly kind?: "commodore";
}
const referenceKey = (ref: CommodoreReference) => ref.kind === "commodore" ? `commodore:${ref.id}` : ref.id;
export interface CommodoreReferenceValue {
  readonly text: string;
  readonly references: readonly CommodoreReference[];
}
export const EMPTY_REFERENCE_VALUE: CommodoreReferenceValue = { text: "", references: [] };

export interface CommodoreReferenceInputHandle {
  focus: (options?: FocusOptions) => void;
  /** + 메뉴 「지휘관 참조」·모바일 @ 원 — 커서 자리에 '@' 를 넣어 목록을 연다. */
  openReferences: () => void;
}

export interface CommodoreReferenceInputProps {
  readonly t: T;
  readonly theaterId: string;
  readonly value: CommodoreReferenceValue;
  readonly onChange: (value: CommodoreReferenceValue) => void;
  readonly disabled?: boolean;
  readonly className: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly ariaDescribedBy?: string;
  /** 폰 화면 — 목록 행이 엄지 높이(46px)가 되고 모바일 토큰 색을 쓴다. */
  readonly phone?: boolean;
  /** 목록이 열려 있지 않을 때의 키 — 보내기·/clear 확인. 처리했으면 preventDefault 한다. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onKeyUp?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onBlur?: () => void;
  readonly onCompositionStart?: () => void;
  readonly onCompositionEnd?: () => void;
  /** 붙여넣거나 끌어 놓은 이미지 — 받는 쪽이 없으면 이미지는 버린다. */
  readonly onFiles?: (files: readonly File[]) => void;
  readonly isFile?: (file: File) => boolean;
  /** TaskForce 등 사령관 보드가 아닌 표면이 공용 입력을 그대로 쓸 때 멘션 후보를 이 사령관들로 한정한다. 주면 목표 후보는 숨긴다. */
  readonly allowedCommodoreIds?: readonly string[];
}

/* ── 순수 판정 ─────────────────────────────────────────────────────── */

/** 채팅 컴포저 덱의 '@' 규칙(readAgentToken)과 같다 — 같은 글자에 두 규칙을 두면 표면마다 다르게 눕는다. */
export function readReferenceToken(value: string, caret: number): { readonly at: number; readonly query: string } | null {
  const at = value.lastIndexOf("@", caret - 1);
  if (at < 0 || at >= caret) return null;
  if (at > 0 && !/\s/.test(value[at - 1] ?? "")) return null;
  const query = value.slice(at + 1, caret);
  if (/[\s@]/.test(query)) return null;
  return { at, query };
}

const sameValue = (a: CommodoreReferenceValue, b: CommodoreReferenceValue) =>
  a.text === b.text && a.references.length === b.references.length && a.references.every((reference, index) => referenceKey(reference) === (b.references[index] ? referenceKey(b.references[index]!) : undefined));

const stripMarks = (text: string) => text.split(CONVERSATION_REFERENCE_MARK).join("");

const TOKEN_CLASS = MENTION_CHIP_CLASS;

function isToken(node: Node | null | undefined): boolean {
  return !!node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).dataset.refId !== undefined;
}

/**
 * DOM → 값. 글자 노드는 표식을 지운 글자, 토큰은 표식 하나, `<br>` 은 줄바꿈이다. 루트의 마지막 `<br>` 은 브라우저가 빈 끝 줄에
 * 커서를 세우려고 두는 자리표라 세지 않는다. 브라우저가 문단을 블록으로 나눴으면(붙여넣기 실행 취소 등) 블록 앞에 줄바꿈을 둔다.
 */
function serialize(root: HTMLElement): CommodoreReferenceValue {
  let text = "";
  const references: CommodoreReference[] = [];
  const walk = (parent: Node) => {
    parent.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) { text += stripMarks((child as Text).data); return; }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const element = child as HTMLElement;
      if (isToken(element)) {
        text += CONVERSATION_REFERENCE_MARK;
        references.push({ id: element.dataset.refId!, title: element.dataset.refTitle ?? "", ...(element.dataset.refKind === "commodore" ? { kind: "commodore" as const } : {}) });
        return;
      }
      if (element.tagName === "BR") { if (!(parent === root && element === root.lastChild)) text += "\n"; return; }
      if ((element.tagName === "DIV" || element.tagName === "P") && text && !text.endsWith("\n")) text += "\n";
      walk(element);
    });
  };
  walk(root);
  return { text, references };
}

/** 입력 토큰과 편집 명령이 같은 칩을 그리게 하는 한 스펙. 제목은 데이터 그대로고, `@`·✕는 칩이 붙인다. */
function tokenSpec(t: T, reference: CommodoreReference): MentionChipMarkup {
  return {
    label: reference.title,
    removeLabel: t("commodore.reference.remove", { title: reference.title }),
    attributes: {
      contenteditable: "false",
      "data-ref-id": reference.id,
      "data-ref-title": reference.title,
      "data-ref-kind": reference.kind ?? "objective",
      "aria-label": t("commodore.reference.token", { title: reference.title }),
    },
  };
}

function tokenNode(t: T, reference: CommodoreReference): HTMLElement {
  return mentionChipElement(document, tokenSpec(t, reference));
}

/** 토큰을 골라 지우는 편집 명령 — Backspace·Delete·✕가 같은 길이라 실행 취소가 토큰을 그 자리에 되살린다. */
function deleteToken(root: HTMLElement, token: HTMLElement): void {
  root.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNode(token);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  if (!document.execCommand("delete")) {
    range.collapse(true);
    token.remove();
    selection?.removeAllRanges();
    selection?.addRange(range);
    root.normalize();
  }
}

/** 편집 명령(insertHTML)으로 넣는 토큰 — `tokenNode` 와 같은 마크업. 아바타 칸의 자리표 글자는 아바타가 서면서 비워진다(빈 칸은 명령이 버린다). */
function tokenHtml(t: T, reference: CommodoreReference): string {
  return mentionChipHtml(tokenSpec(t, reference));
}

/** 같은 지휘관의 두 번째 토큰과 상한을 넘는 토큰을 걷는다 — 앞의 것이 남는다. 걷었으면 참. */
function dropExtraTokens(root: HTMLElement): boolean {
  const seen = new Set<string>();
  let dropped = false;
  for (const node of Array.from(root.querySelectorAll<HTMLElement>("[data-ref-id]"))) {
    const id = `${node.dataset.refKind ?? "objective"}:${node.dataset.refId ?? ""}`;
    if (seen.has(id) || seen.size >= MAX_COMMODORE_REFERENCES) { node.remove(); dropped = true; continue; }
    seen.add(id);
  }
  if (dropped) root.normalize();
  return dropped;
}

/** 놓은 점의 커서 자리 — Chromium·WebKit 은 `caretRangeFromPoint`, Firefox 는 `caretPositionFromPoint` 만 안다. */
function dropRange(x: number, y: number): Range | null {
  if (typeof document.caretRangeFromPoint === "function") return document.caretRangeFromPoint(x, y);
  const position = (document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }).caretPositionFromPoint?.(x, y);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  return range;
}

/** 값 → DOM. 짝이 없는 표식은 버린다. 끝이 줄바꿈이면 그 빈 줄에 커서가 서도록 자리표 `<br>` 하나를 더 둔다. */
function build(root: HTMLElement, t: T, value: CommodoreReferenceValue): void {
  root.replaceChildren();
  let index = 0;
  const lines = value.text.split("\n");
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) root.append(document.createElement("br"));
    line.split(CONVERSATION_REFERENCE_MARK).forEach((piece, pieceIndex) => {
      if (pieceIndex > 0) {
        const reference = value.references[index];
        index += 1;
        if (reference) root.append(tokenNode(t, reference));
      }
      if (piece) root.append(document.createTextNode(piece));
    });
  });
  if (value.text.endsWith("\n")) root.append(document.createElement("br"));
}

function placeCaretAtEnd(root: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function caretInside(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return root.contains(range.startContainer) ? range : null;
}

/** 커서 앞 '@' 질의 — 커서가 글자 노드 안에 접혀 있을 때만이다. 토큰·줄바꿈 바로 뒤의 '@' 는 그 노드의 첫 글자라 문두로 읽힌다. */
function caretToken(root: HTMLElement): { readonly node: Text; readonly at: number; readonly end: number; readonly query: string } | null {
  const range = caretInside(root);
  if (!range || !range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const node = range.startContainer as Text;
  const before = node.data.slice(0, range.startOffset);
  const token = readReferenceToken(before, before.length);
  return token ? { node, at: token.at, end: range.startOffset, query: token.query } : null;
}

/** 접힌 커서 바로 앞(뒤) 노드가 토큰이면 그 토큰. 글자 노드 한가운데면 없다. */
function tokenBesideCaret(root: HTMLElement, forward: boolean): HTMLElement | null {
  const range = caretInside(root);
  if (!range || !range.collapsed) return null;
  const { startContainer: container, startOffset: offset } = range;
  let sibling: Node | null;
  if (container.nodeType === Node.TEXT_NODE) {
    const text = container as Text;
    if (forward ? offset < text.length : offset > 0) return null;
    sibling = forward ? text.nextSibling : text.previousSibling;
  } else sibling = forward ? container.childNodes[offset] ?? null : container.childNodes[offset - 1] ?? null;
  return isToken(sibling) ? (sibling as HTMLElement) : null;
}

/* ── 목록 ─────────────────────────────────────────────────────────── */

type RowStatus = "running" | "review" | "pending" | "missionsDone" | "done" | "commodore";
interface Candidate {
  readonly objective: CommodoreReference;
  readonly boardObjective?: Objective;
  readonly missions?: Objective["missions"];
  readonly description?: string;
  readonly commodoreRunning?: boolean;
  readonly status: RowStatus;
}

function rowStatus(objective: Objective): RowStatus {
  if (objective.done) return "done";
  if (objective.awaitingReview) return "review";
  if (!objective.commenced) return "pending";
  if (objective.awaitingHandoff) return "missionsDone";
  return "running";
}

type CandidateGroup = "commodore" | "active" | "pending" | "done";
const GROUP_ORDER: readonly CandidateGroup[] = ["commodore", "active", "pending", "done"];
const GROUP_LABEL = {
  commodore: "commodore.name",
  active: "commodore.reference.groupActive",
  pending: "commodore.reference.groupPending",
  done: "commodore.reference.groupDone",
} as const satisfies Record<CandidateGroup, CommodoreMessageKey>;

/** 묶음 — 시작 전(`pending`)과 완료(`done`)만 따로 서고 나머지(진행·결정·검토·임무 완료)는 「진행 중」이다. 판정 순서는 `rowStatus` 그대로다. */
function groupOf(status: RowStatus): CandidateGroup {
  return status === "commodore" ? "commodore" : status === "done" ? "done" : status === "pending" ? "pending" : "active";
}

/**
 * '@' 후보 — 보드에 선 같은 Theater 의 목표(보드가 이미 보관·닫힌 목표를 거른다). 「진행 중」 → 「시작 전」 → 「완료됨」 순서로 세운 뒤
 * 상한으로 자른다. 질의는 제목(대소문자 무시)이나 id 머리로 좁힌다.
 */
function candidatesOf(objectives: readonly Objective[], query: string): readonly Candidate[] {
  const needle = query.trim().toLowerCase();
  const matched = objectives.filter((objective) => !objective.removed && (!needle || objective.title.toLowerCase().includes(needle) || objective.id.toLowerCase().startsWith(needle)));
  const rows = matched.map((objective) => ({ objective, boardObjective: objective, missions: objective.missions, status: rowStatus(objective) }));
  return GROUP_ORDER.flatMap((group) => rows.filter((row) => groupOf(row.status) === group)).slice(0, MAX_ROWS);
}

/**
 * 사령관 기록 줄이 가리키는 목표를 찾는 자리 — 보드의 목표와 읽어 둔 끝난 목표. 끝난 목표를 아직 못 읽었으면 `finished` 는 null 이라
 * 줄이 못 찾은 목표를 지워졌다고 말하지 않는다. 읽기는 같은 화면의 참조 호스트(`useCommodoreReferenceHost`)가 시작한다.
 */
export function useCommodoreObjectiveIndex(theaterId: string): CommodoreObjectiveIndex {
  const board = useObjectiveTheater(theaterId);
  const read = () => (finishedObjectivesLoaded(theaterId) ? finishedObjectives(theaterId) : null);
  const finished = useSyncExternalStore(subscribeFinishedObjectivesStore, read, read);
  return useMemo(() => ({ live: board.objectives, finished }), [board.objectives, finished]);
}

/* ── 입력 ─────────────────────────────────────────────────────────── */

interface ListState {
  readonly open: boolean;
  readonly query: string;
  readonly index: number;
}
const CLOSED: ListState = { open: false, query: "", index: 0 };

export const CommodoreReferenceInput = forwardRef<CommodoreReferenceInputHandle, CommodoreReferenceInputProps>(function CommodoreReferenceInput(props, ref) {
  const { t, theaterId, value, onChange, disabled = false, className, placeholder, ariaLabel, ariaDescribedBy, phone = false, allowedCommodoreIds } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const emitted = useRef<CommodoreReferenceValue | null>(null);
  const composing = useRef(false);
  const pendingPick = useRef<CommodoreReference | null>(null);
  /** Esc 로 닫은 '@' 자리 — 질의가 그 자리에 있는 동안은 다시 열지 않는다. */
  const dismissed = useRef<{ node: Text; at: number } | null>(null);
  const [list, setList] = useState<ListState>(CLOSED);
  const [slots, setSlots] = useState<readonly { readonly node: HTMLElement; readonly id: string }[]>([]);
  const listId = useId();
  const latest = useRef(props);
  latest.current = props;

  // 목표 후보는 같은 보드의 목표다 — 보관함(`/finished`)은 '@'에 서지 않는다. 받을 준비된 다른 사령관을 그 위에 둔다.
  const { objectives } = useObjectiveTheater(theaterId);
  const coreT = useCoreT();
  const consoleState = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
  const objectiveRecordById = useMemo(
    () => new Map(consoleState.objectiveRecords.map((record) => [record.id, record] as const)),
    [consoleState.objectiveRecords],
  );
  // 시작 전·완료 목표는 세션(root/fold)이 없어 rowOf에 들지 않을 수 있으므로 avatarObjectiveId·cluster.id까지 함께 색인한다.
  const clusterRowById = useMemo(() => {
    const map = new Map<string, NonNullable<(typeof clusterIndex.rows)[number]["cluster"]["row"]>>();
    for (const [id, layout] of clusterIndex.rowOf) {
      if (layout.cluster.row) map.set(id, layout.cluster.row);
    }
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row) continue;
      if (layout.cluster.avatarObjectiveId && !map.has(layout.cluster.avatarObjectiveId)) map.set(layout.cluster.avatarObjectiveId, row);
      if (!map.has(layout.cluster.id)) map.set(layout.cluster.id, row);
    }
    return map;
  }, [clusterIndex]);
  // 보관된 완료 목표는 후보가 아니라 얼굴의 원천이다 — 기록·초안 토큰의 아바타(`ReferenceMark`)가 그 목표를 찾는다. 목록을 열 때마다
  // 다시 읽어 방금 보관된 목표의 토큰 얼굴도 서게 한다(같은 Theater 를 읽는 중이면 겹쳐 보내지 않는다).
  useEffect(() => { if (list.open) loadFinishedObjectives(theaterId); }, [list.open, theaterId]);
  const commodores = useCommodoreList();
  const candidates = useMemo((): readonly Candidate[] => {
    if (!list.open) return [];
    const query = list.query.trim().toLowerCase();
    const allowed = allowedCommodoreIds ? new Set(allowedCommodoreIds) : null;
    const peers: Candidate[] = commodores.filter((row) => row.commodoreId !== theaterId && (allowed ? allowed.has(row.commodoreId) : row.active)).flatMap((row) => {
      const title = commodoreSectionLabel(row, t("commodore.name"));
      const description = row.theaters.map((theater) => theater.label).join(" · ");
      if (query && !`${title} ${description} ${row.commodoreId}`.toLowerCase().includes(query)) return [];
      return [{ objective: { kind: "commodore", id: row.commodoreId, title }, description, commodoreRunning: row.run.phase === "turn", status: "commodore" }];
    });
    if (allowed) return peers.slice(0, MAX_ROWS);
    return [...peers, ...candidatesOf(objectives, list.query)].slice(0, MAX_ROWS);
  }, [list.open, list.query, objectives, commodores, theaterId, t, allowedCommodoreIds]);
  const taken = useMemo(() => new Set(value.references.map(referenceKey)), [value.references]);
  const full = value.references.length >= MAX_COMMODORE_REFERENCES;
  // 이미 붙었거나 상한에 닿은 행은 흐리게 서고 방향키가 건너뛴다(덱 키 문법).
  const keyRows = useMemo(() => candidates.map((candidate) => ({ disabled: full || taken.has(referenceKey(candidate.objective)) })), [candidates, full, taken]);
  const index = composerDeckActiveIndex(keyRows, list.index);

  /** 토큰 아바타 자리 — DOM 을 다시 읽어 바뀐 경우에만 다시 그린다(실행 취소가 토큰 노드를 되살려도 그 자리에 아바타가 선다). */
  const slotsRef = useRef<readonly { readonly node: HTMLElement; readonly id: string }[]>([]);
  const scanTokens = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const next = Array.from(root.querySelectorAll<HTMLElement>(`.${MENTION_CHIP_MARK_CLASS}`)).map((node) => ({ node, id: `${node.parentElement?.dataset.refKind === "commodore" ? "commodore:" : ""}${node.parentElement?.dataset.refId ?? ""}` }));
    const current = slotsRef.current;
    if (current.length === next.length && current.every((slot, at) => slot.node === next[at]!.node)) return;
    // 처음 보는 자리에 이미 든 것은 브라우저가 복제한 지난 아바타다(실행 취소) — 비우고 새로 그린다. 아는 자리는 React 가 그리는 중이다.
    const known = new Set(current.map((slot) => slot.node));
    for (const slot of next) if (!known.has(slot.node)) slot.node.replaceChildren();
    slotsRef.current = next;
    setSlots(next);
  }, []);

  const refreshList = useCallback(() => {
    // 조합 중에도 질의는 자란다 — 조합 중인 글자로 목록을 좁힌다(Enter 는 조합이 끝난 뒤 고른다).
    const root = rootRef.current;
    const token = root && document.activeElement === root ? caretToken(root) : null;
    // 닫은 '@' 가 사라졌거나(지웠거나 커서가 떠났다) 다른 자리의 '@' 면 닫음을 잊는다 — 지운 뒤 같은 자리에 다시 친 '@' 도 목록을 연다.
    if (dismissed.current && (!token || dismissed.current.node !== token.node || dismissed.current.at !== token.at)) dismissed.current = null;
    const open = !!token && !dismissed.current;
    setList((current) => {
      if (!open) return current.open ? CLOSED : current;
      if (current.open && current.query === token!.query) return current;
      return { open: true, query: token!.query, index: 0 };
    });
  }, []);

  const emit = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    dropExtraTokens(root);
    const next = serialize(root);
    emitted.current = next;
    root.classList.toggle("is-empty", next.text.length === 0);
    scanTokens();
    if (!sameValue(next, latest.current.value)) latest.current.onChange(next);
  }, [scanTokens]);

  // 바깥 값이 우리가 낸 값과 다르면(보낸 뒤 비우기·초안 복원·Theater 바뀜) DOM 을 다시 세운다. 초점이 있으면 커서는 끝으로.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (emitted.current && sameValue(emitted.current, value)) return;
    build(root, t, value);
    emitted.current = value;
    root.classList.toggle("is-empty", value.text.length === 0);
    if (document.activeElement === root) placeCaretAtEnd(root);
    scanTokens();
    setList(CLOSED);
  }, [value, t, scanTokens]);

  // 잠긴 입력(보내는 중·지우는 중·오프라인)에서는 토큰 ✕도 탭 순서에서 빠진다 — 입력 자체가 tabIndex -1 인데 ✕만 남으면
  // 잠긴 초안에 키보드로 들어가게 된다. 다시 세운 토큰까지 덮도록 값이 바뀔 때마다 맞춘다.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const remove of root.querySelectorAll<HTMLElement>(`.${MENTION_CHIP_REMOVE_CLASS}`)) remove.tabIndex = disabled ? -1 : 0;
  }, [disabled, value]);

  // 커서가 화살표·클릭으로 옮겨 가면 '@' 자리를 다시 읽는다.
  useEffect(() => {
    const onSelection = () => { const root = rootRef.current; if (root && document.activeElement === root) refreshList(); };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [refreshList]);

  useEffect(() => { if (disabled) setList(CLOSED); }, [disabled]);

  const pick = useCallback((objective: CommodoreReference) => {
    const root = rootRef.current;
    if (!root) return;
    const current = serialize(root);
    if (current.references.some((reference) => referenceKey(reference) === referenceKey(objective)) || current.references.length >= MAX_COMMODORE_REFERENCES) return;
    const token = caretToken(root);
    if (!token) { setList(CLOSED); return; }
    const range = document.createRange();
    range.setStart(token.node, token.at);
    range.setEnd(token.node, token.end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const reference = objective;
    // '@질의' 를 토큰으로 갈아 끼우고 뒤에 빈칸 하나 — 이어 쓰기 자리이고, 줄 끝 비편집 노드 뒤에서 커서가 사라지는 Chromium 버릇도 피한다.
    // 편집 명령이라 실행 취소 기록에 든다. 명령을 받지 않는 브라우저에서만 DOM 을 직접 고친다.
    if (document.execCommand("insertHTML", false, tokenHtml(latest.current.t, reference))) {
      // 명령은 커서를 넣은 토큰의 글자 안(비편집 영역)에 남긴다 — 토큰 바로 뒤로 옮긴 뒤 빈칸을 친다.
      const inserted = Array.from(root.querySelectorAll<HTMLElement>("[data-ref-id]")).find((node) => node.dataset.refId === reference.id);
      if (inserted) {
        const after = document.createRange();
        after.setStartAfter(inserted);
        after.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(after);
      }
      document.execCommand("insertText", false, " ");
    } else {
      range.deleteContents();
      const space = document.createTextNode(" ");
      range.insertNode(space);
      range.insertNode(tokenNode(latest.current.t, reference));
      const after = document.createRange();
      after.setStart(space, 1);
      after.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(after);
      root.normalize();
    }
    dismissed.current = null;
    setList(CLOSED);
    emit();
  }, [emit]);

  const choose = useCallback((candidate: Candidate | undefined) => {
    if (!candidate) return;
    const { objective } = candidate;
    if (taken.has(referenceKey(objective)) || full) return;
    pick(objective);
  }, [taken, full, pick]);

  const insertText = (text: string) => {
    const lines = stripMarks(text).replace(/\r\n?/g, "\n").split("\n");
    lines.forEach((line, at) => {
      if (at > 0) document.execCommand("insertLineBreak");
      if (line) document.execCommand("insertText", false, line);
    });
  };

  useImperativeHandle(ref, () => ({
    focus: (options) => {
      const root = rootRef.current;
      if (!root) return;
      root.focus(options);
      if (!caretInside(root)) placeCaretAtEnd(root);
    },
    openReferences: () => {
      const root = rootRef.current;
      if (!root || latest.current.disabled) return;
      root.focus({ preventScroll: true });
      const range = caretInside(root);
      if (!range) placeCaretAtEnd(root);
      // 앞 글자가 공백·문두가 아니면 빈칸을 하나 두고 '@' — 깨움 규칙이 문장 중간의 '@' 를 리터럴로 눕히기 때문이다.
      const caret = caretInside(root);
      let before = "";
      if (caret && caret.startContainer.nodeType === Node.TEXT_NODE) before = (caret.startContainer as Text).data.slice(0, caret.startOffset);
      else if (caret) { const prev = caret.startContainer.childNodes[caret.startOffset - 1]; before = prev ? (isToken(prev) ? CONVERSATION_REFERENCE_MARK : prev.nodeName === "BR" ? "\n" : prev.textContent ?? "") : ""; }
      dismissed.current = null;
      document.execCommand("insertText", false, before && !/\s$/.test(before) ? " @" : "@");
    },
  }), []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    // 잠긴 입력은 키로 초안을 바꾸지 않는다 — 초점이 ✕ 같은 자식에 남아 있어도 같다.
    if (!root || latest.current.disabled) return;
    const imeKey = event.nativeEvent.isComposing || event.keyCode === 229;
    if (list.open && imeKey && index >= 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); return; }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        const candidate = candidates[index];
        // 한글 조합 중 Enter 는 조합을 끝낸 뒤 고른다 — 조합이 이미 끝난 브라우저(Safari: compositionend 가 먼저)는 다음 틱에 고른다.
        if (composing.current) pendingPick.current = candidate?.objective ?? null;
        else if (candidate) setTimeout(() => choose(candidate), 0);
        return;
      }
    }
    // 덱 키 문법(SDK) — ↑↓ 는 고를 수 있는 행만 돌고, Enter·Tab 은 고르기, Esc 는 목록만 닫는다(그 '@' 자리에서는 다시 열지 않는다).
    if (list.open && composerDeckKeyDown(event, {
      rows: keyRows,
      activeIndex: index,
      setActive: (at) => setList((current) => ({ ...current, index: at })),
      pick: (at) => choose(candidates[at]),
      dismiss: () => {
        const token = caretToken(root);
        dismissed.current = token ? { node: token.node, at: token.at } : null;
        setList(CLOSED);
      },
    })) return;
    const removeHit = event.target instanceof Element ? event.target.closest(`.${MENTION_CHIP_REMOVE_CLASS}`) : null;
    if (removeHit && (event.key === "Enter" || event.key === " " || event.key === "Backspace" || event.key === "Delete")) {
      const token = removeHit.closest(`.${TOKEN_CLASS}`);
      if (token instanceof HTMLElement && root.contains(token)) {
        event.preventDefault();
        deleteToken(root, token);
        emit();
        return;
      }
    }
    if (!imeKey && (event.key === "Backspace" || event.key === "Delete") && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const token = tokenBesideCaret(root, event.key === "Delete");
      if (token) {
        event.preventDefault();
        deleteToken(root, token);
        emit();
        return;
      }
    }
    latest.current.onKeyDown?.(event);
  };

  const onBeforeInput = (event: InputEvent) => {
    const type = event.inputType;
    // 문단 나눔은 줄바꿈 하나로(블록 div 를 만들지 않는다). 서식·HTML 끌어 놓기는 받지 않는다.
    if (type === "insertParagraph") { event.preventDefault(); document.execCommand("insertLineBreak"); return; }
    if (type.startsWith("format") || type === "insertFromDrop" || type === "insertFromPasteAsQuotation") event.preventDefault();
  };
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.addEventListener("beforeinput", onBeforeInput);
    return () => root.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const { onFiles, isFile } = latest.current;
    const files = Array.from(event.clipboardData.files).filter((file) => (isFile ? isFile(file) : false));
    if (files.length) { onFiles?.(files); return; }
    const text = event.clipboardData.getData("text/plain");
    if (text) insertText(text);
  };

  /** 토큰을 누르면 토큰을 통째로 고르지 않고 커서를 가까운 쪽 끝에 둔다 — 고른 채 두면 다음 글자가 토큰을 지운다. ✕만 토큰을 지운다. */
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    const target = event.target instanceof Element ? event.target.closest(`.${TOKEN_CLASS}`) : null;
    if (!root || !target || !root.contains(target) || latest.current.disabled || event.button !== 0) return;
    event.preventDefault();
    const remove = event.target instanceof Element ? event.target.closest(`.${MENTION_CHIP_REMOVE_CLASS}`) : null;
    if (remove && target instanceof HTMLElement && target.contains(remove)) {
      deleteToken(root, target);
      emit();
      return;
    }
    const rect = target.getBoundingClientRect();
    const range = document.createRange();
    if (event.clientX < rect.left + rect.width / 2) range.setStartBefore(target);
    else range.setStartAfter(target);
    range.collapse(true);
    root.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  const onCompositionEnd = (_event: CompositionEvent<HTMLDivElement>) => {
    composing.current = false;
    latest.current.onCompositionEnd?.();
    const objective = pendingPick.current;
    pendingPick.current = null;
    if (objective) setTimeout(() => pick(objective), 0);
  };

  const activeId = list.open && index >= 0 && candidates[index] ? `${listId}-${candidates[index]!.objective.id}` : undefined;
  return (
    <>
      <div
        ref={rootRef}
        className={`${className} objectives-commodore-ref-input${value.text ? "" : " is-empty"}`}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        aria-placeholder={placeholder}
        aria-disabled={disabled || undefined}
        aria-describedby={ariaDescribedBy}
        aria-autocomplete="list"
        aria-controls={list.open ? listId : undefined}
        aria-activedescendant={activeId}
        data-placeholder={placeholder}
        spellCheck={false}
        tabIndex={disabled ? -1 : 0}
        onInput={() => { emit(); refreshList(); }}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => latest.current.onKeyUp?.(event)}
        onMouseDown={onMouseDown}
        onPaste={onPaste}
        // 토큰(`contenteditable=false`) 위에서는 브라우저가 놓기를 받지 않는다 — 글·파일을 끌고 오면 입력창 어디서든 받겠다고 알린다.
        onDragOver={(event) => {
          if (latest.current.disabled) return;
          const types = event.dataTransfer.types;
          if (types.includes("text/plain") || types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          const { onFiles, isFile } = latest.current;
          const files = Array.from(event.dataTransfer.files).filter((file) => (isFile ? isFile(file) : false));
          if (files.length) { onFiles?.(files); return; }
          // 끌어다 놓은 글은 평문으로 놓은 자리에 넣는다 — 서식은 받지 않고(기본 동작을 막은 까닭), 토큰 안이면 토큰 뒤에 둔다.
          const text = event.dataTransfer.getData("text/plain");
          const root = rootRef.current;
          if (!text || !root || latest.current.disabled) return;
          const range = dropRange(event.clientX, event.clientY);
          if (!range || !root.contains(range.startContainer)) return;
          const inToken = range.startContainer instanceof Element ? range.startContainer.closest(`.${TOKEN_CLASS}`) : range.startContainer.parentElement?.closest(`.${TOKEN_CLASS}`);
          if (inToken && root.contains(inToken)) range.setStartAfter(inToken);
          range.collapse(true);
          root.focus({ preventScroll: true });
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          insertText(text);
        }}
        onCompositionStart={() => { composing.current = true; latest.current.onCompositionStart?.(); }}
        onCompositionEnd={onCompositionEnd}
        onFocus={refreshList}
        onBlur={() => { setList(CLOSED); latest.current.onBlur?.(); }}
      />
      {slots.map((slot, at) => createPortal(<ReferenceMark theaterId={theaterId} objectiveId={slot.id} size={16} />, slot.node, `${slot.id}:${at}`))}
      {list.open ? (() => {
        const commodoreRows = candidates.flatMap((candidate, at) => (candidate.status === "commodore" ? [{ candidate, at }] : []));
        const objectiveGroups = (["active", "pending", "done"] as const).flatMap((group) => {
          const rows = candidates.flatMap((candidate, at) => (groupOf(candidate.status) === group ? [{ candidate, at }] : []));
          return rows.length ? [{ group, rows }] : [];
        });
        const avatarSize = phone ? 24 : 22;
        return (
          <ComposerDeck id={listId} label={t("commodore.reference.list")} listbox={candidates.length > 0} contentKey={`${list.query}:${candidates.length}:${full}`} className={`objectives-commodore-ref-list${phone ? " is-phone" : ""}`}>
            {full ? <p className="objectives-commodore-ref-note" role="status">{t("commodore.reference.limit", { count: MAX_COMMODORE_REFERENCES })}</p> : null}
            {commodoreRows.length > 0 ? (
              <ComposerDeckGroup key="commodore" label={t(GROUP_LABEL.commodore)}>
                {commodoreRows.map(({ candidate, at }) => {
                  const { objective } = candidate;
                  const isTaken = taken.has(referenceKey(objective));
                  return (
                    <ComposerMentionRow
                      key={objective.id}
                      id={`${listId}-${objective.id}`}
                      active={at === index}
                      disabled={isTaken || full}
                      className="objectives-commodore-ref-row-commodore"
                      lead={<CommodoreAvatar commodoreId={objective.id} state={candidate.commodoreRunning ? "running" : "idle"} size={avatarSize} label="" decorative />}
                      name={<span className="objectives-commodore-ref-commodore-name">{objective.title}</span>}
                      title={objective.title}
                      ariaLabel={[objective.title, t("commodore.name"), candidate.description ?? "", isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", ")}
                      kind={isTaken ? (
                        <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span>
                      ) : candidate.description ? (
                        <span className="objectives-commodore-ref-theaters">{candidate.description}</span>
                      ) : null}
                      onPick={() => choose(candidate)}
                      onHover={() => setList((current) => (current.index === at ? current : { ...current, index: at }))}
                    />
                  );
                })}
              </ComposerDeckGroup>
            ) : null}
            {commodoreRows.length > 0 && objectiveGroups.length > 0 ? (
              <div className="objectives-commodore-ref-divider" role="separator" aria-hidden="true" />
            ) : null}
            {objectiveGroups.map(({ group, rows }) => (
              <ComposerDeckGroup key={group} label={t(GROUP_LABEL[group])}>
                {rows.map(({ candidate, at }) => {
                  const { objective, boardObjective } = candidate;
                  const isTaken = taken.has(referenceKey(objective));
                  const missions = candidate.missions?.length ?? 0;
                  const doneMissions = candidate.missions?.filter((mission) => mission.done).length ?? 0;
                  const clusterRow = clusterRowById.get(objective.id);
                  const record = objectiveRecordById.get(objective.id);
                  const mark = record
                    ? resolveObjectiveMarkVisual({
                      activity: resolveObjectiveActivity(record, consoleState.objectiveRecordRuntime),
                      objectiveId: record.id,
                      idleArrivalIds,
                    })
                    : undefined;
                  // waiting 은 사령관 대기(isCommodoreWaiting)라 사람 차례(awaiting)로 쓰지 않는다 — 사람 차례는 inboxHolds/personTurnAt 이다.
                  const fallbackState = boardObjective?.done ? "done"
                    : boardObjective?.awaitingReview ? "review"
                    : boardObjective?.running ? "running"
                    : boardObjective && !boardObjective.commenced ? "fresh"
                    : "idle";
                  const rowState = clusterRow?.glyph ?? mark ?? fallbackState;
                  const toneSource = clusterRow ?? (boardObjective && boardObjective.inboxHolds.length > 0 ? { personTurnAt: boardObjective.inboxHolds[0]!.at } : undefined);
                  const tone = compactObjectiveTone(toneSource, rowState);
                  const chipLabel = coreT(COMPACT_STATUS_CHIP_KEY[tone]);
                  const progress = clusterRow?.progress && clusterRow.progress.total > 0
                    ? clusterRow.progress
                    : missions > 0 ? { done: doneMissions, total: missions } : null;
                  return (
                    <ComposerMentionRow
                      key={objective.id}
                      id={`${listId}-${objective.id}`}
                      active={at === index}
                      disabled={isTaken || full}
                      className="objectives-commodore-ref-row-objective"
                      lead={<ReferenceMark theaterId={theaterId} objectiveId={referenceKey(objective)} size={avatarSize} />}
                      name={(
                        <span className="objectives-commodore-ref-objective-head">
                          <CompactObjectiveStatusChip tone={tone} label={chipLabel} />
                          <span className="objectives-commodore-ref-objective-title">{objective.title}</span>
                        </span>
                      )}
                      title={objective.title}
                      ariaLabel={[objective.title, t("commodore.reference.kindObjective"), chipLabel, progress ? `${progress.done}/${progress.total}` : "", isTaken ? t("commodore.reference.taken") : ""].filter(Boolean).join(", ")}
                      kind={isTaken ? (
                        <span className="objectives-commodore-ref-taken"><MenuCheckGlyph /> {t("commodore.reference.taken")}</span>
                      ) : progress ? (
                        <span className="side-bar-cluster-row-progress-static objectives-commodore-ref-progress" aria-hidden="true">
                          <ClusterRowProgressRing progress={progress} />
                        </span>
                      ) : null}
                      onPick={() => choose(candidate)}
                      onHover={() => setList((current) => (current.index === at ? current : { ...current, index: at }))}
                    />
                  );
                })}
              </ComposerDeckGroup>
            ))}
            {candidates.length === 0 ? <ComposerDeckEmpty>{list.query ? t("commodore.reference.empty", { query: list.query }) : t("commodore.reference.none")}</ComposerDeckEmpty> : null}
          </ComposerDeck>
        );
      })() : null}
    </>
  );
});

/**
 * 지휘관(목표)의 몽글 얼굴 — 목록 행·입력 토큰·기록 토큰이 같이 쓴다. 보드에서 사라진 목표면 비운다(제목 글자만 남는다).
 * 활동은 지휘관 Objective 의 끌어올린 활동이고, 턴 뒤 백그라운드 작업은 진행 중으로 접는다(보드와 같은 셈).
 */
export function ReferenceMark({ theaterId, objectiveId, size }: { readonly theaterId: string; readonly objectiveId: string; readonly size: number }) {
  useObjectiveTheater(theaterId);
  if (objectiveId.startsWith("commodore:")) return <CommodoreAvatar commodoreId={objectiveId.slice("commodore:".length)} state="idle" size={size} label="" decorative />;
  return renderObjectiveAvatar(theaterId, objectiveId, size);
}

/**
 * 데스크톱 기록 토큰이 여는 목표 — 팔레트의 목표 결과와 같은 착지(`goToObjective`)다. 완료로 보관된 목표는 살아 있는 목록에 없으므로
 * 읽어 둔 끝난 목표에서 완료를 읽는다(그 목표의 완료 화면을 세우고 보드가 그 레코드를 고른다).
 */
export function openReferencedObjective(commodoreId: string, objectiveId: string): void {
  const live = readTheater(commodoreId).objectives.find((objective) => objective.id === objectiveId);
  const finished = findFinishedObjective(objectiveId);
  const screen = live?.theaterId || finished?.theaterId || "";
  goToObjective(objectiveId, screen, !!(live ?? finished)?.done);
}

/**
 * 기록 말풍선의 참조 토큰 — 표식은 지휘관 얼굴, 누르면 그 목표를 연다(기본은 데스크톱 착지, 폰은 폰 목표 착지를 넘긴다).
 * 호스트 렌더러(`ctx.chat.Transcript`·`Conversation`)가 받는 모양이다. 보관된 완료 목표의 얼굴도 서도록 끝난 목표를 한 번 읽어 둔다.
 */
export function useCommodoreReferenceHost(t: T, theaterId: string, openOnPhone?: (objectiveId: string) => void): AgentChatReferenceHost {
  useEffect(() => { if (!finishedObjectivesLoaded(theaterId)) loadFinishedObjectives(theaterId); }, [theaterId]);
  return useMemo(() => ({
    open: (id: string) => {
      if (id.startsWith("commodore:")) {
        const peerId = id.slice("commodore:".length);
        if (openOnPhone) openCommodoreMobile("log", peerId); else openCommodoreConversation(peerId);
        return;
      }
      if (openOnPhone) openOnPhone(id); else openReferencedObjective(theaterId, id);
    },
    mark: (id: string) => <ReferenceMark theaterId={theaterId} objectiveId={id} size={16} />,
    describe: (reference: { readonly label: string }) => t("commodore.reference.open", { title: reference.label }),
  }), [t, theaterId, openOnPhone]);
}
