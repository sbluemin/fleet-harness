import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { getOwnerWindow, PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { CommodoreAvatar } from "../commodore-avatar.js";

export interface MemberPickerCandidate {
  readonly id: string;
  readonly name: string;
  readonly avatar?: ReactNode;
}

export interface MemberPickerGroup {
  readonly id: string;
  readonly label: string;
  readonly memberIds: readonly string[];
  readonly meta?: string | undefined;
}

/**
 * 태스크포스 멤버 고르기 — '+ 멤버 추가' 트리거 아래에 뜨는 둥근 검색 드롭다운이다.
 * 세부 정보의 멤버 섹션과 새 태스크포스 화면이 같은 것을 쓴다. `PopupPortal` + fixed라
 * `.taskforce-dialog`의 `overflow: auto` 안에 잘리지 않고, 부모 모달과 LIFO 닫기 정합을 유지한다.
 */
export function MemberPicker({ anchor, candidates, searchPlaceholder, emptyText, listLabel, appearance, groups, groupsLabel, onPick, onPickGroup, onClose }: {
  readonly anchor: HTMLElement | null;
  readonly candidates: readonly MemberPickerCandidate[];
  readonly searchPlaceholder: string;
  readonly emptyText: string;
  readonly listLabel: string;
  readonly appearance?: "default" | "world-light" | undefined;
  readonly groups?: readonly MemberPickerGroup[] | undefined;
  readonly groupsLabel?: string | undefined;
  readonly onPick: (id: string) => void;
  readonly onPickGroup?: ((memberIds: readonly string[]) => void) | undefined;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  const layerId = usePopupLayerId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(anchor);
  anchorRef.current = anchor;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef(new Map<number, HTMLButtonElement>());
  const pick = useRef(onPick); pick.current = onPick;
  const pickGroup = useRef(onPickGroup); pickGroup.current = onPickGroup;
  const close = useRef(onClose); close.current = onClose;
  const baseId = useId();
  const listId = `${baseId}-listbox`;
  const candidateById = useMemo(
    () => new Map(candidates.map((row) => [row.id, row])),
    [candidates],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? candidates.filter((row) => row.name.toLowerCase().includes(needle)) : candidates;
  }, [candidates, query]);
  const visibleGroups = useMemo(() => {
    if (!groups?.length || !onPickGroup) return [];
    const needle = query.trim().toLowerCase();
    const matched: MemberPickerGroup[] = [];
    for (const group of groups) {
      const remainingIds = group.memberIds.filter((id) => candidateById.has(id));
      if (remainingIds.length === 0) continue;
      if (needle) {
        const matchesLabel = group.label.toLowerCase().includes(needle);
        const matchesMember = remainingIds.some((id) => candidateById.get(id)?.name.toLowerCase().includes(needle));
        if (!matchesLabel && !matchesMember) continue;
      }
      matched.push({
        id: group.id,
        label: group.label,
        memberIds: remainingIds,
        ...(group.meta ? { meta: group.meta } : {}),
      });
    }
    return matched;
  }, [candidateById, groups, onPickGroup, query]);
  const clamped = filtered.length ? Math.min(active, filtered.length - 1) : 0;
  const activeId = filtered.length ? `${baseId}-option-${filtered[clamped]!.id}` : undefined;

  // 자리는 실측으로 정한다 — 카드 폭은 고정, 높이는 후보 수에 따라 달라진다.
  // 모바일 시트가 스크롤되면 트리거가 움직이므로 같은 측정을 다시 돌린다(아래 dismissOnScroll).
  const place = useRef<() => void>(() => {});
  place.current = () => {
    if (!anchor) return;
    const card = rootRef.current;
    if (!card) return;
    const area = getConsoleAreaRect(getOwnerWindow(anchor));
    const origin = getFixedOrigin(card);
    const rect = anchor.getBoundingClientRect();
    const targetWidth = visibleGroups.length > 0 ? PICKER_WIDTH_WITH_GROUPS : PICKER_WIDTH;
    const width = Math.min(targetWidth, area.width - VIEWPORT_MARGIN * 2);
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left - origin.x, area.width - width - VIEWPORT_MARGIN));
    card.style.width = `${width}px`;
    const height = card.offsetHeight;
    const below = (rect.bottom - origin.y) + PICKER_GAP;
    const above = (rect.top - origin.y) - PICKER_GAP - height;
    const top = below + height + VIEWPORT_MARGIN <= area.height
      ? below
      : above >= VIEWPORT_MARGIN
        ? above
        : Math.max(VIEWPORT_MARGIN, area.height - height - VIEWPORT_MARGIN);
    const rounded = Math.round(top);
    // 스크롤 중에는 React 커밋을 기다리지 않고 같은 프레임에 자리를 옮긴다 — state는 다음 렌더가 같은 값으로 맞춘다.
    if (style) { card.style.left = `${left}px`; card.style.top = `${rounded}px`; }
    setStyle((prev) => prev?.left === left && prev?.top === rounded ? prev : { left, top: rounded });
  };
  useLayoutEffect(() => { place.current(); }, [anchor, filtered.length, visibleGroups.length]);

  // 첫 렌더는 숨김 자리(style 미정)라 focus가 무시된다 — 위치가 정해져 보이게 된 뒤에 둔다.
  useEffect(() => {
    if (style && inputRef.current) {
      getOwnerWindow(inputRef.current)?.focus?.();
      inputRef.current.focus({ preventScroll: true });
    }
  }, [style]);

  // 활성 행이 목록 스크롤 밖에 있으면 따라간다.
  useEffect(() => {
    optionRefs.current.get(clamped)?.scrollIntoView({ block: "nearest" });
  }, [clamped, filtered.length]);

  const anchorRefs = useMemo(() => [anchorRef] as const, []);
  const shouldDismissOnScroll = useCallback((event: Event) => {
    if (event.target instanceof Node && rootRef.current?.contains(event.target)) return false;
    const target = event.target;
    const currentAnchor = anchorRef.current;
    if (target instanceof Element && target.closest('[data-host-surface="mobile-sheet"]')) {
      // 시트 안 스크롤은 닫지 않고 트리거를 따라간다 — 트리거가 스크롤 영역 밖으로 나가면 닫는다.
      if (!currentAnchor?.isConnected) return true;
      if (!target.contains(currentAnchor)) return false;
      const viewport = target.getBoundingClientRect();
      const rect = currentAnchor.getBoundingClientRect();
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return true;
      place.current();
      return false;
    }
    return true;
  }, []);

  usePopupDismiss({
    open: anchor !== null,
    layerId,
    surfaceRef: rootRef,
    anchorRefs,
    outsidePolicy: "topmost",
    dismissOnResize: true,
    dismissOnScroll: shouldDismissOnScroll,
    onDismiss: (reason) => {
      close.current();
      if (reason === "escape" && anchorRef.current?.isConnected) {
        getOwnerWindow(anchorRef.current)?.focus?.();
        anchorRef.current.focus({ preventScroll: true });
      }
    },
  });

  const choose = (id: string) => {
    pick.current(id);
    close.current();
    if (anchor?.isConnected) {
      getOwnerWindow(anchor)?.focus?.();
      anchor.focus({ preventScroll: true });
    }
  };
  const chooseGroup = (memberIds: readonly string[]) => {
    pickGroup.current?.(memberIds);
    close.current();
    if (anchor?.isConnected) {
      getOwnerWindow(anchor)?.focus?.();
      anchor.focus({ preventScroll: true });
    }
  };
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(filtered.length ? (clamped + 1) % filtered.length : 0); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(filtered.length ? (clamped - 1 + filtered.length) % filtered.length : 0); }
    else if (event.key === "Enter") { event.preventDefault(); const row = filtered[clamped]; if (row) choose(row.id); }
    // portal이라 Tab이 소유 팝업의 포커스 가둠에 닿지 않는다 — 닫고 트리거로 돌려 기본 Tab 이동이 트리거에서 이어지게 한다.
    else if (event.key === "Tab") {
      close.current();
      if (anchor?.isConnected) {
        getOwnerWindow(anchor)?.focus?.();
        anchor.focus({ preventScroll: true });
      }
    }
  };
  return (
    <PopupPortal open={anchor !== null} layerId={layerId} mode="modal">
      <div
        ref={rootRef}
        className="taskforce-picker"
        data-appearance={appearance === "world-light" ? "world-light" : undefined}
        style={style ?? { visibility: "hidden" }}
      >
        <input
          ref={inputRef}
          type="search"
          className="taskforce-picker-search"
          value={query}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          {...(activeId ? { "aria-activedescendant": activeId } : {})}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onInputKeyDown}
        />
        {visibleGroups.length > 0 ? (
          <div
            className="taskforce-picker-groups"
            data-testid="taskforce-picker-groups"
            role="group"
            aria-label={groupsLabel ?? listLabel}
          >
            {groupsLabel ? <div className="taskforce-picker-groups-label">{groupsLabel}</div> : null}
            <div className="taskforce-picker-groups-list">
              {visibleGroups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  className="taskforce-picker-group-btn"
                  data-testid="taskforce-picker-group-btn"
                  data-group-id={group.id}
                  onClick={() => chooseGroup(group.memberIds)}
                >
                  <span className="taskforce-picker-group-name">{group.label}</span>
                  <span className="taskforce-picker-group-count">+{group.memberIds.length}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div id={listId} className="taskforce-picker-list" role="listbox" aria-label={listLabel} tabIndex={-1}>
          {filtered.length ? filtered.map((row, index) => (
            <button
              key={row.id}
              id={`${baseId}-option-${row.id}`}
              ref={(node) => {
                if (node) optionRefs.current.set(index, node);
                else optionRefs.current.delete(index);
              }}
              type="button"
              role="option"
              aria-selected={index === clamped}
              tabIndex={-1}
              className="taskforce-picker-option"
              data-active={index === clamped}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(row.id)}
            >
              {row.avatar ?? <CommodoreAvatar commodoreId={row.id} state="idle" size={28} label="" decorative />}
              <span>{row.name}</span>
            </button>
          )) : <p className="taskforce-picker-empty">{emptyText}</p>}
        </div>
      </div>
    </PopupPortal>
  );
}

const PICKER_WIDTH = 220;
const PICKER_WIDTH_WITH_GROUPS = 264;
const PICKER_GAP = 8;
const VIEWPORT_MARGIN = 8;
