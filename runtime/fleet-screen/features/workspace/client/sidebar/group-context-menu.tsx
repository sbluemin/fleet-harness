import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import { AccentToneList } from "../components/accent-tone-list.js";
import { MenuCheckGlyph, FeatureErrorBoundary } from "@fleet-console/ui/react";
import { findAgentObjectiveKind } from "../../../execution/shared/objective-kind.js";
import { ArchiveGlyph } from "../components/archive-glyph.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import type { ObjectiveGroup, ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { anchorElementAt, scrollMovesAnchor } from "../anchored-scroll-dismissal.js";
import { accentToneLabels, resolveAccentColor } from "../objective-accent.js";
import { DatePicker, dueShort } from "../../../objectives/client/date-picker.js";
import { getT as getObjectivesT } from "../../../objectives/client/i18n/index.js";
import { objectivesApi, post, useObjectiveBoard, useObjectiveSummaries } from "../../../objectives/client/objectives-state.js";

export interface GroupContextMenuChipActions {
  readonly onSetGroupId: (groupId: string | null) => void;
  readonly onCreateGroup: (name: string) => void;
  /** 창 닫기 — 캡션 X와 같은 닫기(유예 삭제 + 실행 취소 토스트). 두 번 눌러 확정한 뒤에만 부른다. */
  readonly onCloseObjective: () => void;
  /** 「더블클릭으로 열기」를 켠 사이드바만 — 한 번 클릭이 고르기라 메뉴 맨 위에서 연다. */
  readonly onOpen?: () => void;
  /** 사이드바 칩만 — 이름을 그 칩 자리에서 고친다(F2 와 같은 동작). */
  readonly onRename?: () => void;
}

/** Objective 이 아직 없는 사이드바 줄(시작 전 목표) — 줄 제목 고치기와 보관만 뜻이 있다(그룹·종류 스위치는 Objective 의 것). */
export interface GroupContextMenuRowActions {
  readonly onRename?: () => void;
  /** 보관 — 뿌리 있는 줄의 「보관」과 같은 자리·같은 항목이다. 보관함에서 복원할 수 있다. */
  readonly onArchive: () => void;
}

export interface GroupContextMenuHeaderActions {
  readonly onSetColor: (color: string | null) => void;
  readonly onRename: (name: string) => void;
  readonly onUngroupAll: () => void;
}

// 카드의 어느 변을 앵커에 맞추는가. 우클릭(커서 앵커)은 start — 커서에서 오른쪽으로 펼친다.
// 캡션의 More 버튼은 end — 버튼 오른쪽 변에 맞춰 패널 안쪽으로 펼친다(패널 밖으로 삐져나가지 않는다).
export type GroupContextMenuAlign = "start" | "end";

type GroupContextMenuProps =
  | {
      readonly kind: "actions";
      readonly anchor: DOMRect;
      readonly align?: GroupContextMenuAlign;
      readonly label: string;
      readonly items: readonly { readonly label: string; readonly action: () => void; readonly danger?: boolean }[];
      /** 항목 아래에 그리는 부가 행 — TF 메뉴의 섹션 이동 같은 하위 메뉴 자리다. */
      readonly footer?: ReactNode;
      readonly onClose: () => void;
    }
  | {
      readonly kind: "chip";
      readonly objectiveRecord: ObjectiveRecord;
      readonly groups: readonly ObjectiveGroup[];
      readonly anchor: DOMRect;
      readonly align?: GroupContextMenuAlign;
      readonly actions: GroupContextMenuChipActions;
      readonly onClose: () => void;
    }
  | {
      readonly kind: "row";
      readonly anchor: DOMRect;
      readonly align?: GroupContextMenuAlign;
      readonly actions: GroupContextMenuRowActions;
      readonly onClose: () => void;
    }
  | {
      readonly kind: "group-header";
      readonly group: ObjectiveGroup;
      readonly anchor: DOMRect;
      readonly align?: GroupContextMenuAlign;
      readonly actions: GroupContextMenuHeaderActions;
      readonly onClose: () => void;
    };

const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;

export function GroupContextMenu(props: GroupContextMenuProps) {
  const t = useT();
  const { anchor, onClose } = props;
  const align = props.align ?? "start";
  const layerId = usePopupLayerId();
  const popup = usePopupLayer();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const anchorElementRef = useRef<Element | null>(null);
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);

  // 자리는 실측으로 정한다 — 카드를 먼저 숨긴 채 그려 폭·높이를 읽는다. 추정 높이로 뒤집기를
  // 판정하면 섹션 하나가 늘어날 때마다 화면 아래에서 조용히 잘린다.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const win = getOwnerWindow(card) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(card);
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const rawLeft = align === "end" ? anchor.right - width : anchor.left;
    const winLeft = Math.max(area.left + VIEWPORT_MARGIN, Math.min(rawLeft, area.right - width - VIEWPORT_MARGIN));
    const below = anchor.bottom + POPOVER_GAP;
    const above = anchor.top - POPOVER_GAP - height;
    // 아래가 맞으면 아래, 아니면 위. 양쪽 다 모자라면 Console 영역 안으로 밀어 넣는다 — 잘리는 것보다 겹치는 편이 낫다.
    const winTop = below + height + VIEWPORT_MARGIN <= area.bottom
      ? below
      : above >= area.top + VIEWPORT_MARGIN
        ? above
        : Math.max(area.top + VIEWPORT_MARGIN, area.bottom - height - VIEWPORT_MARGIN);
    setStyle({ position: "fixed", left: winLeft - origin.x, top: Math.round(winTop - origin.y) });
  }, [align, anchor]);

  useEffect(() => {
    // 앵커 자리의 주인은 열린 뒤 한 번만 짚는다 — 오버레이가 덮은 뒤라 오버레이는 건너뛴다.
    anchorElementRef.current = anchorElementAt(anchor, cardRef.current?.parentElement, popup?.screenDocument ?? document);
  }, [anchor, popup]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnBlur: true,
    dismissOnResize: true,
    dismissOnScroll: (event) => scrollMovesAnchor(event, anchor, anchorElementRef.current, cardRef.current),
    outsidePolicy: "cascade",
    onDismiss: () => onClose(),
  });

  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div className="group-context-menu-overlay" data-native-browser-transparent data-keep-objective-active role="presentation" onPointerDown={(e) => e.stopPropagation()}>
        <div
          ref={cardRef}
          className="group-context-menu-card"
          role="menu"
          aria-label={props.kind === "actions" ? props.label : props.kind === "group-header" ? t("sidebar.groupMenu.groupOptions", { name: props.group.name }) : t("sidebar.groupMenu.objectiveRecordOptions")}
          style={style ?? { position: "fixed", left: 0, top: 0, visibility: "hidden" }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {props.kind === "actions" ? <>{props.items.map((item) => <button key={item.label} type="button" role="menuitem" className={`group-context-menu-item${item.danger ? " group-context-menu-item--danger" : ""}`} onClick={() => { onClose(); item.action(); }}><span className="group-context-menu-item__name">{item.label}</span></button>)}{props.footer}</> : props.kind === "chip" ? (
            <ChipMenuContent {...props} />
          ) : props.kind === "row" ? (
            <RowMenuContent actions={props.actions} onClose={onClose} />
          ) : (
            <GroupHeaderMenuContent {...props} />
          )}
        </div>
      </div>
    </PopupPortal>
  );
}

function ChipMenuContent({
  objectiveRecord,
  groups,
  actions,
  onClose,
}: {
  objectiveRecord: ObjectiveRecord;
  groups: readonly ObjectiveGroup[];
  actions: GroupContextMenuChipActions;
  onClose: () => void;
}) {
  const t = useT();
  const [showNewInput, setShowNewInput] = useState(false);
  const [newName, setNewName] = useState(() => t("sidebar.groupMenu.defaultName", { n: groups.length + 1 }));
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (showNewInput) { inputRef.current?.select(); }
  }, [showNewInput]);

  usePopupDismiss({
    open: showNewInput,
    surfaceRef: inputRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => setShowNewInput(false),
  });

  const confirmNewGroup = () => {
    const name = newName.trim();
    if (!name) return;
    actions.onCreateGroup(name);
    onClose();
  };

  const { onOpen, onRename } = actions;
  return (
    <>
      {onOpen || onRename ? (
        <>
          {onOpen ? (
            <button type="button" className="group-context-menu-item" role="menuitem" onClick={() => { onClose(); onOpen(); }}>
              <span className="group-context-menu-item__glyph" aria-hidden="true"><OpenGlyph /></span>
              <span className="group-context-menu-item__name">{t("sidebar.groupMenu.open")}</span>
              <kbd className="group-context-menu-item__key" aria-hidden="true">↵</kbd>
            </button>
          ) : null}
          {onRename ? <RenameItem onRename={onRename} onClose={onClose} /> : null}
          <div className="group-context-menu-divider" aria-hidden="true" />
        </>
      ) : null}
      <ObjectiveDueMenuSection objectiveRecord={objectiveRecord} onClose={onClose} />
      <PluginObjectiveMenuSection objectiveRecord={objectiveRecord} onClose={onClose} />
      <div className="group-context-menu-section-label">{t("sidebar.groupMenu.sectionGroup")}</div>
      {groups.map((group) => {
        const color = resolveAccentColor(group.color);
        const isSelected = objectiveRecord.groupId === group.id;
        return (
          <button
            key={group.id}
            type="button"
            className={`group-context-menu-item${isSelected ? " is-selected" : ""}`}
            role="menuitemradio"
            aria-checked={isSelected}
            onClick={() => { actions.onSetGroupId(isSelected ? null : group.id); onClose(); }}
          >
            <span
              className="group-context-menu-item__dot"
              style={color ? { background: color } as CSSProperties : undefined}
              aria-hidden="true"
            />
            <span className="group-context-menu-item__name">{group.name}</span>
            <CheckMark />
          </button>
        );
      })}
      {showNewInput ? (
        <input
          ref={inputRef}
          className="group-context-menu-new-input"
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !composingRef.current) { e.preventDefault(); confirmNewGroup(); }
            if (e.key === "Escape") { e.preventDefault(); setShowNewInput(false); }
          }}
          onBlur={() => setShowNewInput(false)}
          aria-label={t("sidebar.groupMenu.newGroupNameAria")}
          placeholder={t("sidebar.groupMenu.groupNamePlaceholder")}
        />
      ) : (
        <button
          type="button"
          className="group-context-menu-item group-context-menu-item--new"
          role="menuitem"
          onClick={() => setShowNewInput(true)}
        >
          <PlusMark />
          <span className="group-context-menu-item__name">{t("sidebar.groupMenu.newGroup")}</span>
        </button>
      )}
      <div className="group-context-menu-divider" aria-hidden="true" />
      <CloseWindowItem onCloseObjective={actions.onCloseObjective} onClose={onClose} />
    </>
  );
}

/** 뿌리 없는 줄의 메뉴 — 뿌리 있는 줄 메뉴의 첫 칸(이름 바꾸기)과 끝 칸(보관)만 같은 모양·같은 자리로 선다. */
function RowMenuContent({ actions, onClose }: { actions: GroupContextMenuRowActions; onClose: () => void }) {
  return (
    <>
      {actions.onRename ? (
        <>
          <RenameItem onRename={actions.onRename} onClose={onClose} />
          <div className="group-context-menu-divider" aria-hidden="true" />
        </>
      ) : null}
      <CloseWindowItem onCloseObjective={actions.onArchive} onClose={onClose} />
    </>
  );
}

function RenameItem({ onRename, onClose }: { onRename: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <button type="button" className="group-context-menu-item" role="menuitem" onClick={() => { onClose(); onRename(); }}>
      <span className="group-context-menu-item__glyph" aria-hidden="true"><RenameGlyph /></span>
      <span className="group-context-menu-item__name">{t("sidebar.groupMenu.rename")}</span>
      <kbd className="group-context-menu-item__key" aria-hidden="true">F2</kbd>
    </button>
  );
}

function OpenGlyph() {
  return <svg viewBox="0 0 14 14"><path d="M5.5 3H3.5a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1H10a1 1 0 0 0 1-1V8.5M8 2.5h3.5V6M11.5 2.5 6.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function RenameGlyph() {
  return <svg viewBox="0 0 14 14"><path d="M2.5 11.5h2.2l6.4-6.4a1.3 1.3 0 0 0-2.2-2.2L2.5 9.3v2.2ZM8 4l2.2 2.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/**
 * 보관 — 메뉴의 맨 끝 칸(Windows 11 작업 표시줄 메뉴의 「창 닫기」 자리). 한 번에 보관하고 메뉴를 닫는다 —
 * 되돌리기는 토스트와 ⌘Z가, 복원은 보관함이 맡는다. 캡션·칩과 같은 보관 글리프를 쓴다.
 * Enter를 누르고 있는 반복 입력은 받지 않는다 — 메뉴를 연 키가 그대로 보관까지 이어지면 안 된다.
 */
function CloseWindowItem({ onCloseObjective, onClose }: { onCloseObjective: () => void; onClose: () => void }) {
  const t = useT();
  const trigger = () => {
    onClose();
    onCloseObjective();
  };
  return (
    <button
      type="button"
      className="group-context-menu-item group-context-menu-item--close"
      role="menuitem"
      onClick={trigger}
      onKeyDownCapture={(event) => {
        if (!event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <span className="group-context-menu-item__glyph" aria-hidden="true"><ArchiveGlyph /></span>
      <span className="group-context-menu-item__name">{t("sidebar.groupMenu.archive")}</span>
    </button>
  );
}

/**
 * Objective 종류가 메뉴에 싣는 섹션 — 이 Objective에 **대한** 스위치(관찰·컴퓨터 사용 같은).
 * 캡션의 ···와 사이드바 우클릭이 같은 카드를 열므로 여기 한 번만 서면 두 진입점이 같은 것을
 * 본다. 실패해도 메뉴의 나머지는 살아야 하므로 조각만 조용히 비운다.
 */
function PluginObjectiveMenuSection({ objectiveRecord, onClose }: { objectiveRecord: ObjectiveRecord; onClose: () => void }) {
  const registry = useFeatureRegistry();
  const language = useConsoleLocale();
  const descriptor = findAgentObjectiveKind(registry.objectiveRecordKinds);
  if (!descriptor?.objectiveRecordMenu) return null;
  return (
    <FeatureErrorBoundary fallback={<></>}>
      {descriptor.objectiveRecordMenu({ objectiveRecord, language, onClose })}
      <div className="group-context-menu-divider" aria-hidden="true" />
    </FeatureErrorBoundary>
  );
}

/**
 * 기한 섹션 — 「오늘까지」 토글과 「기한」 날짜 선택(달력의 「기한 없음」·같은 날 다시 고르기로 해제).
 * 목표 보드가 아직 없거나 끝난 목표에는 서지 않는다(사이드바 줄도 끝난 목표의 오늘까지·기한을 그리지 않는다).
 * 지휘관이 일하는 동안에는 잠긴다 — 서버가 같은 기준으로 거절한다.
 */
function ObjectiveDueMenuSection({ objectiveRecord, onClose }: { objectiveRecord: ObjectiveRecord; onClose: () => void }) {
  const language = useConsoleLocale();
  const lang = language === "ko" ? "ko" : "en";
  const board = useObjectiveBoard(objectiveRecord.commodoreId);
  const summaries = useObjectiveSummaries();
  const objective = board.loaded ? board.objectives.find((candidate) => candidate.id === objectiveRecord.id) ?? null : null;
  if (!objective || objective.done) return null;
  // 지휘관 자신의 활동만 본다 — 구성원이 일하는 것은 서버도 거절하지 않는다(끌어올리기 전 값 ownActivity).
  const summary = summaries.find((candidate) => candidate.id === objective.id);
  const activity = summary ? summary.ownActivity ?? summary.activity : null;
  const locked = activity === "running" || activity === "background";
  const patch = (next: Record<string, unknown>) => {
    const api = objectivesApi();
    if (api) void post(api, "/objective/patch", { objectiveId: objective.id, patch: next, language: lang }).catch(() => undefined);
  };
  return <ObjectiveScheduleMenu objective={objective} locked={locked} language={lang} patch={patch} onClose={onClose} />;
}

/** 기한 입력의 표현만 공유한다. 조회와 쓰기 권한·대상은 호출자가 소유한다. */
export function ObjectiveScheduleMenu({ objective, locked, language: lang, patch, onClose }: {
  readonly objective: { readonly today: boolean; readonly dueDate?: string | null };
  readonly locked: boolean;
  readonly language: "en" | "ko";
  readonly patch: (next: Record<string, unknown>) => void;
  readonly onClose: () => void;
}) {
  const t = getObjectivesT(lang);
  const [dateAnchor, setDateAnchor] = useState<DOMRect | null>(null);
  const dueButton = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <div className="group-context-menu-section-label">{t("objectives.schedule.title")}</div>
      <button
        type="button"
        className={`group-context-menu-item group-context-menu-item--switch${objective.today ? " is-selected" : ""}`}
        role="menuitemcheckbox"
        aria-checked={objective.today}
        disabled={locked}
        onClick={() => { patch({ today: !objective.today }); onClose(); }}
      >
        <span className="group-context-menu-item__glyph" aria-hidden="true"><TodayGlyph /></span>
        <span className="group-context-menu-item__name">{t("objectives.tabs.today")}</span>
        <CheckMark />
      </button>
      <button
        ref={dueButton}
        type="button"
        className="group-context-menu-item"
        role="menuitem"
        aria-haspopup="dialog"
        aria-expanded={dateAnchor !== null}
        disabled={locked}
        onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setDateAnchor((value) => (value ? null : new DOMRect(rect.right + 4, rect.top, 0, rect.height))); }}
      >
        <span className="group-context-menu-item__glyph" aria-hidden="true"><DueGlyph /></span>
        <span className="group-context-menu-item__name">{t("objectives.schedule.due")}</span>
        {objective.dueDate ? <span className="group-context-menu-item__key">{dueShort(objective.dueDate, lang)}</span> : null}
      </button>
      {dateAnchor ? <DatePicker anchor={dateAnchor} trigger={dueButton} value={objective.dueDate ?? null} language={lang} t={t} onPick={(next) => { patch({ dueDate: next }); onClose(); }} onClose={() => setDateAnchor(null)} /> : null}
      <div className="group-context-menu-divider" aria-hidden="true" />
    </>
  );
}

function TodayGlyph() {
  return <svg viewBox="0 0 14 14"><circle cx="7" cy="7" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M7 1.5v1.4M7 11.1v1.4M1.5 7h1.4M11.1 7h1.4M3.1 3.1l1 1M9.9 9.9l1 1M10.9 3.1l-1 1M4.1 9.9l-1 1" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>;
}

function DueGlyph() {
  return <svg viewBox="0 0 14 14"><rect x="2" y="3" width="10" height="9" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M2 6h10M4.8 1.8v2.4M9.2 1.8v2.4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>;
}

function GroupHeaderMenuContent({
  group,
  actions,
  onClose,
}: {
  group: ObjectiveGroup;
  actions: GroupContextMenuHeaderActions;
  onClose: () => void;
}) {
  const t = useT();
  const [renameValue, setRenameValue] = useState(group.name);
  const [ungroupArmed, setUngroupArmed] = useState(false);
  const composingRef = useRef(false);

  const confirmRename = () => {
    const name = renameValue.trim();
    if (!name || name === group.name) { onClose(); return; }
    actions.onRename(name);
    onClose();
  };

  return (
    <>
      {/* 그룹 색은 durable 스키마상 팔레트 키 중 하나로 필수다(무색 그룹 미지원). None 항목은 제공하지 않는다. */}
      <AccentToneList
        label={t("sidebar.groupMenu.sectionColor")}
        accentKey={group.color}
        includeNone={false}
        labels={accentToneLabels(t)}
        onSelect={(key) => {
          if (key) actions.onSetColor(key);
          onClose();
        }}
      />
      <div className="group-context-menu-divider" aria-hidden="true" />
      <div className="group-context-menu-section-label">{t("sidebar.groupMenu.sectionRename")}</div>
      <input
        className="group-context-menu-new-input"
        type="text"
        value={renameValue}
        onChange={(e) => setRenameValue(e.target.value)}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !composingRef.current) { e.preventDefault(); confirmRename(); }
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }}
        onBlur={confirmRename}
        aria-label={t("sidebar.groupMenu.groupNameAria")}
      />
      <div className="group-context-menu-divider" aria-hidden="true" />
      <button
        type="button"
        className={`group-context-menu-item group-context-menu-item--danger${ungroupArmed ? " is-armed" : ""}`}
        role="menuitem"
        onClick={() => {
          if (!ungroupArmed) { setUngroupArmed(true); return; }
          actions.onUngroupAll();
          onClose();
        }}
        aria-label={ungroupArmed ? t("sidebar.groupMenu.confirmUngroupAria") : t("sidebar.groupMenu.ungroupAria")}
      >
        {ungroupArmed ? t("sidebar.groupMenu.confirmUngroupAll") : t("sidebar.groupMenu.ungroupAll")}
      </button>
    </>
  );
}

function PlusMark() {
  return (
    <svg viewBox="0 0 14 14" className="group-context-menu-item__plus" aria-hidden="true">
      <path d="M7 2.5v9M2.5 7h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function CheckMark() {
  return <MenuCheckGlyph className="group-context-menu-item__check" />;
}
