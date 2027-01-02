import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import {
  ADMIRAL_CHIP_IDS,
  computeAdmiralChips,
  type AdmiralChipId,
  type CompanionChipAvoidY,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { CommandBoardGlyph } from "../../flow/client/command-board-glyph.js";
import type { CompanionMessageKey } from "./i18n.js";
import "./companion-work-chip.css";

interface Point { readonly x: number; readonly y: number }

/** 제독·사령관·태스크포스 곁에 나란히 서는 네 칩의 화면 좌표(CSS px). 왼쪽 칸 밖에서 바깥쪽을 고른다. */
export function placeCompanionChips(
  area: { readonly width: number; readonly height: number },
  anchor: CompanionPlacementAnchor,
  leftPanel: number,
  toCss: number,
  avoidY?: CompanionChipAvoidY | null,
): Readonly<Record<AdmiralChipId, Point>> {
  const shiftedArea = { width: Math.max(1, area.width - leftPanel), height: area.height };
  const shiftedAnchor = { ...anchor, x: anchor.x - leftPanel };
  const { chat, list, flow, console } = computeAdmiralChips(shiftedArea, shiftedAnchor, avoidY);
  const at = ({ x, y }: Point): Point => ({ x: (x + leftPanel) * toCss, y: y * toCss });
  return { chat: at(chat), list: at(list), flow: at(flow), console: at(console) };
}

/** 목록의 전체 채팅에 읽지 않은 말이 있다. 창 하나에 선 모두의 「목록」이 함께 본다. */
let listUnread = false;
const listUnreadListeners = createListenerSet();
export function setCompanionListUnread(next: boolean): void {
  if (listUnread === next) return;
  listUnread = next;
  listUnreadListeners.emit();
}
const readListUnread = (): boolean => listUnread;

/** 네 칩의 화면 낭독용 이름. 제독·사령관·태스크포스가 같은 목록을 쓴다. `listUnread`는 새 말이 있을 때의 「목록」이다. */
export function companionChipLabels(
  t: (key: CompanionMessageKey) => string,
): Readonly<Record<AdmiralChipId | "listUnread", string>> {
  return {
    chat: t("companion.ways.openChat"),
    list: t("companion.chips.list"),
    listUnread: t("companion.chips.listUnread"),
    flow: t("companion.ways.openFlow"),
    console: t("companion.ways.openConsole"),
  };
}

const GLYPHS: Record<AdmiralChipId, React.JSX.Element> = {
  chat: <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.3 4.8a2 2 0 0 1 2-2h7.4a2 2 0 0 1 2 2v4.4a2 2 0 0 1-2 2H6.6l-2.6 2.1V11.2h-.1a1.6 1.6 0 0 1-1.6-1.6z" /></svg>,
  list: <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.8 4h.01M2.8 8h.01M2.8 12h.01" /></svg>,
  flow: <CommandBoardGlyph size={13} />,
  console: <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="2.8" width="12" height="10.4" rx="2.2" /><path d="M2.2 6h11.6M4.4 4.5h.01M6.2 4.5h.01" /></svg>,
};

/** 칩 무리가 차지한 직사각형(화면 좌표). 칩이 없으면 `null`이다. */
export function chipsBoundingBox(group: HTMLElement | null): { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } | null {
  if (!group) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const button of group.querySelectorAll("button")) {
    const rect = button.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  return left <= right && top <= bottom ? { left, top, right, bottom } : null;
}

/** 캐릭터의 바깥쪽 어깨를 따라 서는 작은 아이콘 칩. 평소에는 숨어 있다가 커서를 올리면 나온다. 이름표와 기본 툴팁은 두지 않고 화면 낭독용 이름만 남긴다. */
export function CompanionAdmiralChips({ shown, open, near, at, accent, groupLabel, labels, groupRef, onPress, onHover, onLeave }: {
  readonly shown: boolean;
  /** 지금 펴져 있는 칸의 칩. */
  readonly open: Readonly<Partial<Record<AdmiralChipId, boolean>>>;
  /** 커서가 캐릭터나 칩 가까이에 있거나 키보드·길게 누르기로 폈다. */
  readonly near: boolean;
  /** 칩의 가운데. 무대 왼쪽 위에서 잰다. */
  readonly at: Readonly<Record<AdmiralChipId, Point>>;
  readonly accent: CSSProperties | undefined;
  readonly groupLabel: string;
  readonly labels: ReturnType<typeof companionChipLabels>;
  readonly groupRef?: RefObject<HTMLDivElement | null> | undefined;
  readonly onPress: (id: AdmiralChipId) => void;
  readonly onHover: (hovering: boolean) => void;
  readonly onLeave?: (() => void) | undefined;
}) {
  /** 키보드로 온 칩. 감춰 둔 것도 초점이 오면 보인다. */
  const [focused, setFocused] = useState<AdmiralChipId | null>(null);
  const unread = useSyncExternalStore(listUnreadListeners.subscribe, readListUnread, readListUnread);
  const localRef = useRef<HTMLDivElement | null>(null);
  const ref = groupRef ?? localRef;
  const latestLeave = useRef(onLeave);
  latestLeave.current = onLeave;

  useEffect(() => {
    const group = ref.current;
    if (!group || !shown) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        latestLeave.current?.();
        return;
      }
      if (!/^Arrow/u.test(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const buttons = [...group.querySelectorAll("button")];
      if (buttons.length === 0) return;
      const index = buttons.findIndex((button) => button === document.activeElement);
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? buttons.length - 1 : 1;
      buttons[index < 0 ? 0 : (index + step) % buttons.length]?.focus({ preventScroll: true });
    };
    group.addEventListener("keydown", onKeyDown);
    return () => group.removeEventListener("keydown", onKeyDown);
  }, [ref, shown]);

  return (
    <div ref={ref} className="companion-admiral-chips" role="group" aria-label={groupLabel}>
      {ADMIRAL_CHIP_IDS.map((id) => {
        const point = at[id];
        // 감춘 칩은 누르는 자리도 내놓는다. 그 자리를 누르면 뒤 앱이 받는다.
        const out = shown && (near || focused === id);
        // 펴 둔 목록에서는 그 줄의 점이 보인다.
        const fresh = id === "list" && unread && open.list !== true;
        return <button
          key={id}
          type="button"
          className="companion-work-chip companion-admiral-chip"
          data-chip={id}
          data-on={out || undefined}
          {...(out ? { "data-companion-hit": "" } : {})}
          inert={!shown}
          aria-haspopup={id === "flow" ? "dialog" : undefined}
          aria-expanded={id === "console" ? undefined : open[id] === true}
          aria-label={labels[fresh ? "listUnread" : id]}
          data-testid={`companion-${id}-chip`}
          // `transform`으로 옮기면 숨으며 줄어드는 크기가 자리까지 줄인다.
          style={{ ...accent, translate: `${point.x}px ${point.y}px` }}
          // 쓰던 입력창이 초점을 잃지 않는다.
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerEnter={() => onHover(true)}
          onPointerLeave={() => onHover(false)}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setFocused(id); }}
          onBlur={() => setFocused(null)}
          onClick={() => onPress(id)}
        >
          {GLYPHS[id]}
          {fresh ? <span className="companion-chip-dot" aria-hidden="true" /> : null}
        </button>;
      })}
    </div>
  );
}
