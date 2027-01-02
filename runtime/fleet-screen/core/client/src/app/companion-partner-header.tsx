import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { taskforceRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import {
  AdmiralDesktopHoverPicker,
  AdmiralDesktopMenu,
  useAdmiralDesktop,
  useAdmiralDesktopHover,
} from "../../../../features/admiral/client/admiral-desktop.js";
import { takeAdmiralWelcomeAvatarRect } from "../../../../features/admiral/client/admiral-welcome.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { CommodoreAvatar } from "../../../../features/commodore/client/commodore-avatar.js";
import { useCommodoreMongleState } from "../../../../features/commodore/client/commodore-header.js";
import { taskforceAccent } from "../../../../features/commodore/client/taskforce/taskforce-accent.js";
import { TaskforceStack } from "../../../../features/commodore/client/taskforce/taskforce-stack.js";
import { FleetFeedGlyph } from "../../../../features/fleet-feed/client/identity.js";
import { SwarmGlyph } from "../../../../features/objectives/client/swarm-glyph.js";
import { AvatarContextPill } from "../../../../features/workbench/client/conversation/context-rail/avatar-context-pill.js";
import { useOutCommodores } from "../../../../features/workbench/client/sidebar/commodore-desktop.js";
import type { ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import type { DesktopOutCommodore } from "../../../../slots/index.js";
import { MachineChip } from "../chrome/components/machine-chip.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { CommanderFace, type CompanionCommander } from "./companion-commander.js";
import { matchesPartnerText, orderPartners, partnersWithDrafts, type CompanionPartner } from "./companion-partners.js";
import "./companion-partner.css";

const TEXT = {
  ko: {
    change: (name: string) => `지금 상대 ${name}. 눌러서 바꾸기`,
    back: "제독에게 돌아가기", backWaiting: "제독에게 돌아가기. 확인할 일이 있어요",
    backToFlow: "플로우로 돌아가기", backToFeed: (name: string) => `${name}의 읽던 자리로 돌아가기`,
    changeCommander: (title: string) => `지금 상대 ${title} 지휘관. 눌러서 바꾸기`, nowCommander: (title: string) => `이제 ${title} 지휘관에게 말해요`,
    list: "말할 상대", find: "이름이나 마지막 말로 찾기", none: "검색 결과가 없어요.",
    asks: (name: string) => `${name}, 답을 기다려요`, replied: (name: string) => `${name}, 새 답을 남겼어요`,
    more: (n: number) => `${n}명 더 보기`,
    current: "지금 상대", ask: "답 기다림", new: "새 답", running: "답하는 중", draft: "쓰던 글",
    now: (name: string) => `이제 ${name}에게 말해요`, nowRoom: (name: string, n: number) => `이제 ${name}의 ${n}명에게 함께 말해요`, nowFeed: (name: string) => `지금 보는 곳은 ${name}`,
    people: (n: number) => `${n}명`, paused: "이어갈지 확인", asksRoom: (name: string) => `${name}, 논의를 이어갈지 기다려요`,
  },
  en: {
    change: (name: string) => `Talking to ${name}. Press to change`,
    back: "Back to Admiral", backWaiting: "Back to Admiral. Something is waiting for you",
    backToFlow: "Back to Flow", backToFeed: (name: string) => `Back to where you were reading in ${name}`,
    changeCommander: (title: string) => `Talking to the Commander of ${title}. Press to change`, nowCommander: (title: string) => `Now talking to the Commander of ${title}`,
    list: "Who to talk to", find: "Find by name or last message", none: "No matches.",
    asks: (name: string) => `${name} is waiting for your answer`, replied: (name: string) => `${name} left a new reply`,
    more: (n: number) => `Show ${n} more`,
    current: "Talking now", ask: "Needs answer", new: "New reply", running: "Working", draft: "Draft",
    now: (name: string) => `Now talking to ${name}`, nowRoom: (name: string, n: number) => `Now talking to all ${n} in ${name}`, nowFeed: (name: string) => `Now reading ${name}`,
    people: (n: number) => `${n} people`, paused: "Continue?", asksRoom: (name: string) => `${name} is waiting for you to continue`,
  },
} as const;
type Text = (typeof TEXT)["ko"] | (typeof TEXT)["en"];

const AVATAR_PX = 80;
const FLY_MS = 460;
const FLY_EASING = "cubic-bezier(0.3, 1.18, 0.4, 1)";
const SEED_RADIUS = 15;
const SURFACE_RADIUS = 18;

function motionReduced(doc: Document): boolean {
  return doc.documentElement.dataset.reduceMotion === "on"
    || doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function CommodoreFace({ id, size, name }: { readonly id: string; readonly size: number; readonly name: string }) {
  return <CommodoreAvatar commodoreId={id} state={useCommodoreMongleState(id)} size={size} label={name} decorative figure={size === AVATAR_PX} />;
}

/** 전체 채팅의 얼굴. 머리에서는 마지막에 말한 사람들이, 줄에서는 그 그림이 선다. */
function FeedFace({ partner, size }: { readonly partner: CompanionPartner; readonly size: number }) {
  return size === AVATAR_PX ? <TaskforceStack members={(partner.members ?? []).slice(0, 4)} size={size} />
    : <span className="companion-partner-feed" style={{ width: size, height: size }} aria-hidden="true"><FleetFeedGlyph size={Math.round(size * 0.56)} /></span>;
}

/** 태스크포스는 겹쳐 선 여럿으로, 사령관은 한 명으로 보인다. 상태는 그 상대의 머신에서 읽는다. */
function PartnerFace({ partner, size }: { readonly partner: CompanionPartner; readonly size: number }) {
  return (
    <MachineScope machine={partner.server}>
      {partner.fleetFeed ? <FeedFace partner={partner} size={size} /> : partner.members ? <TaskforceStack members={partner.members} size={size} /> : <CommodoreFace id={partner.id} size={size} name={partner.name} />}
    </MachineScope>
  );
}

/** 나는 그림의 틀. 몽글 하나는 그 캔버스, 태스크포스는 겹친 자리 전체다. */
function boxOf(source: Element): DOMRect {
  return (source.querySelector(".taskforce-stack") ?? source.querySelector("canvas") ?? source).getBoundingClientRect();
}

/** 지금 그려진 몽글을 그대로 옮겨 담은 그림. 새로 그리면 첫 장이 비어 깜빡인다. */
export function pictureOf(source: Element | null, doc: Document): HTMLCanvasElement | null {
  const view = doc.defaultView;
  if (!source || !view) return null;
  const frame = boxOf(source);
  if (frame.width <= 0 || frame.height <= 0) return null;
  const density = Math.max(2, view.devicePixelRatio);
  const copy = doc.createElement("canvas");
  copy.width = Math.round(frame.width * density);
  copy.height = Math.round(frame.height * density);
  try {
    const paint = copy.getContext("2d");
    for (const canvas of source.querySelectorAll("canvas")) {
      if (canvas.width === 0 || canvas.height === 0 || view.getComputedStyle(canvas).visibility === "hidden") continue;
      // 움직임을 이어 붙인 큰 그림은 창으로 보이는 한 장면만 옮긴다.
      const whole = canvas.getBoundingClientRect();
      const shown = canvas.parentElement && view.getComputedStyle(canvas.parentElement).overflow === "hidden" ? canvas.parentElement.getBoundingClientRect() : whole;
      const zoom = canvas.width / whole.width;
      paint?.drawImage(
        canvas,
        (shown.left - whole.left) * zoom, (shown.top - whole.top) * zoom, shown.width * zoom, shown.height * zoom,
        (shown.left - frame.left) * density, (shown.top - frame.top) * density, shown.width * density, shown.height * density,
      );
    }
  } catch {
    return null;
  }
  return copy;
}

interface Spot { readonly x: number; readonly y: number; readonly size: number }

interface Flight { readonly stop: () => void }

/** 고른 몽글이 위 자리로 오르고, 있던 몽글은 제 자리로 물러난다. 이어서 누르면 날던 곳에서 다시 출발한다. */
function usePartnerFlight(rowRef: RefObject<HTMLElement | null>, avatarRef: RefObject<HTMLElement | null>, backRef: RefObject<HTMLElement | null>) {
  const flight = useRef<Flight | null>(null);
  const flying = useRef<HTMLElement | null>(null);
  const prepared = useRef<((toBack: boolean) => void) | null>(null);
  useEffect(() => () => flight.current?.stop(), []);
  /** 상대가 바뀌기 전에 불러 지금의 모습과 자리를 붙든다. */
  const prepare = (source: Element | null): void => {
    const row = rowRef.current;
    const avatar = avatarRef.current;
    prepared.current = null;
    if (!row || !avatar || motionReduced(row.ownerDocument) || typeof row.animate !== "function") {
      flight.current?.stop();
      return;
    }
    const doc = row.ownerDocument;
    const origin = row.getBoundingClientRect();
    const scale = origin.width / row.offsetWidth || 1;
    const spot = (box: DOMRect): Spot => {
      return { x: (box.left - origin.left) / scale, y: (box.top - origin.top) / scale, size: box.width / scale };
    };
    const rising = pictureOf(source, doc);
    const leaving = pictureOf(avatar, doc);
    const seenFrom = source ? spot(boxOf(source)) : null;
    const seenOld = spot((flying.current ?? avatar).getBoundingClientRect());
    flight.current?.stop();
    prepared.current = (toBack) => {
      // 이름표 폭이 달라지면 가운데 선 줄도 옮겨 앉는다. 떠나던 자리는 화면에서 그대로여야 한다.
      const moved = (origin.left - row.getBoundingClientRect().left) / scale;
      const from = seenFrom && { ...seenFrom, x: seenFrom.x + moved };
      const old = { ...seenOld, x: seenOld.x + moved };
      const home: Spot = { x: avatar.offsetLeft, y: avatar.offsetTop, size: AVATAR_PX };
      const back = backRef.current;
      const away: Spot = toBack && back ? { x: back.offsetLeft, y: back.offsetTop, size: back.offsetWidth } : { x: old.x + 26, y: old.y + 34, size: 24 };
      const running: Animation[] = [];
      const pieces: HTMLElement[] = [];
      const at = ({ x, y, size }: Spot): string => `translate(${x}px, ${y}px) scale(${size / AVATAR_PX})`;
      const fly = (picture: HTMLCanvasElement | null, start: Spot, end: Spot, frames: readonly number[]): HTMLElement | null => {
        if (!picture) return null;
        const piece = doc.createElement("span");
        piece.className = "companion-partner-flight";
        piece.setAttribute("aria-hidden", "true");
        piece.append(picture);
        row.append(piece);
        pieces.push(piece);
        running.push(piece.animate([{ transform: at(start) }, { transform: at(end) }], { duration: FLY_MS, easing: FLY_EASING, fill: "forwards" }));
        running.push(piece.animate(frames.map((opacity) => ({ opacity })), { duration: FLY_MS, fill: "forwards" }));
        return piece;
      };
      flying.current = from && fly(rising, from, home, [1, 1, 1, 0]);
      fly(leaving, old, away, toBack ? [1, 1, 1, 0] : [1, 0, 0]);
      const face = avatar.firstElementChild;
      if (face) running.push(face.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], { duration: FLY_MS }));
      if (toBack && back) running.push(back.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: FLY_MS }));
      const mine: Flight = {
        stop: () => {
          for (const animation of running) animation.cancel();
          for (const piece of pieces) piece.remove();
          if (flight.current === mine) {
            flight.current = null;
            flying.current = null;
          }
        },
      };
      flight.current = mine;
      void running[0]?.finished.then(mine.stop, () => undefined);
    };
  };
  /** 새 상대가 그려진 직후에 부른다. */
  const launch = (toBack: boolean): void => {
    prepared.current?.(toBack);
    prepared.current = null;
  };
  return { prepare, launch };
}

const FlowGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <path d="M2.8 3h2.8v10H2.8zM6.6 3h2.8v6.4H6.6zM10.4 3h2.8v8.4h-2.8z" />
  </svg>
);

const RISE_MS = 720;
const RISE_EASING = "cubic-bezier(0.4, 0.14, 0.2, 1)";

/** 첫 말을 보내면 첫 화면 가운데에 있던 제독이 위로 오르고, 이름표는 거의 닿을 무렵 피어난다. */
function useRiseFromWelcome(rowRef: RefObject<HTMLElement | null>, avatarRef: RefObject<HTMLElement | null>): void {
  const origin = useRef<DOMRectReadOnly | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (origin.current === undefined) origin.current = takeAdmiralWelcomeAvatarRect();
    // 바탕화면에서 아직 들어오는 중이면 새 자리로 바로 방향을 튼다.
    if (avatarRef.current?.closest("[data-admiral-out]")) return undefined;
    const from = origin.current;
    const avatar = avatarRef.current;
    if (!from || !avatar || typeof avatar.animate !== "function" || motionReduced(avatar.ownerDocument)) return undefined;
    const to = avatar.getBoundingClientRect();
    if (to.width <= 0) return undefined;
    const x = from.left + from.width / 2 - (to.left + to.width / 2);
    const y = from.top + from.height / 2 - (to.top + to.height / 2);
    const running = [avatar.animate([{ transform: `translate(${x}px, ${y}px) scale(${from.width / to.width})` }, { transform: "none" }], { duration: RISE_MS, easing: RISE_EASING })];
    for (const later of rowRef.current?.querySelectorAll(".avatar-context-trigger, .companion-partner-side") ?? []) {
      running.push(later.animate([{ opacity: 0, transform: "translateY(-6px) scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: 320, delay: 440, easing: RISE_EASING, fill: "backwards" }));
    }
    return () => { for (const animation of running) animation.cancel(); };
  }, [avatarRef, rowRef]);
}

/** 대화를 연 화면으로 돌아가는 길. */
export interface PartnerOrigin {
  readonly label: string;
  readonly icon: ReactNode;
}

/** 지휘관과 말하는 중임을 나타내는 값. 사령관이나 단체방의 id와 겹치지 않는다. */
export const commanderKey = (objectiveId: string): string => `objective:${objectiveId}`;

/** 이 사령관이나 태스크포스가 바탕화면에 나가 있어 상단 아바타를 흐리게 남길 상태인가. */
function isPartnerAway(out: readonly DesktopOutCommodore[], partner: CompanionPartner | undefined): boolean {
  if (!partner) return false;
  const rowId = partner.members ? taskforceRowId(partner.id) : partner.id;
  return out.some((item) => item.away && item.connectionId === partner.server.id && item.commodoreId === rowId);
}

const askText = ({ members, name }: CompanionPartner, text: Text): string => members ? text.asksRoom(name) : text.asks(name);

/** 아바타에서 자라나는 목록. 제독, 사령관, 단체방만 두고 지휘관은 두지 않는다. 열 때의 순서를 지켜, 고르는 사이 자리가 바뀌어 잘못 누르지 않게 한다. */
function PartnerList({ open, onGone, partners, partnerId, admiralName, admiralFace, text, seedRef, onPick, onClose }: {
  readonly open: boolean;
  readonly onGone: () => void;
  readonly partners: readonly CompanionPartner[];
  /** 지휘관과 말하는 중이면 `commanderKey`다. */
  readonly partnerId: string | null;
  readonly admiralName: string;
  readonly admiralFace: AdmiralAvatarProps;
  readonly text: Text;
  readonly seedRef: RefObject<HTMLElement | null>;
  readonly onPick: (id: string | null, source: Element | null, byKey: boolean) => void;
  readonly onClose: (refocus: boolean) => void;
}) {
  const [order] = useState(() => orderPartners(partners).map(({ id }) => id));
  const [drafts] = useState(() => partnersWithDrafts(partners));
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null | undefined>(undefined);
  const faceRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [ahead, setAhead] = useState<{ readonly id: string; readonly up: boolean } | null>(null);

  const byId = useMemo(() => new Map(partners.map((partner) => [partner.id, partner])), [partners]);
  const ids = useMemo(() => {
    const known = new Set(order);
    // 전체 채팅은 제독 다음에 선다.
    const feed = (id: string): boolean => byId.get(id)?.fleetFeed === true;
    const listed = [...order, ...partners.filter(({ id }) => !known.has(id)).map(({ id }) => id)];
    const all = [...listed.filter(feed), ...listed.filter((id) => !feed(id))];
    const names: (string | null)[] = matchesPartnerText(admiralName, query) ? [null] : [];
    const messages: string[] = [];
    for (const id of all) {
      const partner = byId.get(id);
      if (!partner) continue;
      if (matchesPartnerText(partner.name, query)) names.push(id);
      // 전체 채팅의 마지막 말은 누군가의 말이다. 그 말로 찾으면 그 사람이 나온다.
      else if (!partner.fleetFeed && matchesPartnerText(partner.last, query)) messages.push(id);
    }
    return [...names, ...messages];
  }, [admiralName, byId, order, partners, query]);
  // 검색 중에는 지금 상대라도 첫 결과를 고른다. 이름 대신 다른 상대의 마지막 말로 넘어가지 않게 한다.
  const preferred = query.trim() ? ids[0] : ids.find((id) => id !== partnerId) ?? ids[0];
  const chosen = active !== undefined && ids.includes(active) ? active : preferred;
  const domId = (id: string | null): string => `companion-partner-${id ?? "admiral"}`;

  const clip = (from: Element | null): string => {
    const surface = faceRef.current!;
    const width = surface.offsetWidth;
    const height = surface.offsetHeight;
    if (!from) return `inset(0px 0px 0px 0px round ${SURFACE_RADIUS}px)`;
    const box = surface.getBoundingClientRect();
    const seed = from.getBoundingClientRect();
    const scale = box.width / width || 1;
    const inside = (value: number, max: number): number => Math.max(0, Math.min(max, value / scale));
    const top = inside(seed.top - box.top, height - 8);
    const left = inside(seed.left - box.left, width - 8);
    return `inset(${top}px ${inside(box.right - seed.right, width - left - 8)}px ${inside(box.bottom - seed.bottom, height - top - 6)}px ${left}px round ${SEED_RADIUS}px)`;
  };
  const height = useRef(0);
  useLayoutEffect(() => {
    const surface = faceRef.current;
    const seed = seedRef.current;
    if (!surface || !seed || typeof surface.animate !== "function" || motionReduced(surface.ownerDocument)) {
      if (!open) onGone();
      return undefined;
    }
    const now = getComputedStyle(surface).clipPath;
    const start = now && now !== "none" ? now : open ? clip(seed) : clip(null);
    for (const animation of surface.getAnimations()) if (animation.id === "partner-list") animation.cancel();
    const animation = surface.animate([{ clipPath: start }, { clipPath: open ? clip(null) : clip(seed) }], {
      id: "partner-list", duration: open ? 400 : 240, easing: open ? "cubic-bezier(0.22, 0.85, 0.25, 1)" : "cubic-bezier(0.4, 0, 0.25, 1)", fill: "forwards",
    });
    height.current = surface.offsetHeight;
    animation.onfinish = () => {
      if (open) animation.cancel();
      else onGone();
    };
    return undefined;
    // 열리고 닫힐 때만 자란다. 찾는 동안의 높이는 아래에서 잇는다.
  }, [open]);
  useLayoutEffect(() => {
    const surface = faceRef.current;
    if (!surface || !open) return;
    const before = height.current;
    height.current = surface.offsetHeight;
    if (!before || before === height.current || typeof surface.animate !== "function" || motionReduced(surface.ownerDocument)) return;
    surface.animate([
      { clipPath: `inset(0px 0px ${height.current - before}px 0px round ${SURFACE_RADIUS}px)` },
      { clipPath: clip(null) },
    ], { duration: 200, easing: "cubic-bezier(0.22, 0.85, 0.25, 1)" });
  }, [ids.length, open]);

  useEffect(() => {
    // 손가락으로 쓰는 화면에서는 고르기도 전에 자판이 목록을 가리지 않게 한다.
    if (window.matchMedia?.("(hover: none)").matches) return;
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const lookAhead = (): void => {
    const list = listRef.current;
    if (!list) return;
    const top = list.scrollTop;
    const bottom = top + list.clientHeight;
    const hidden = [...list.querySelectorAll<HTMLElement>("[data-partner-ask]")]
      .find((row) => row.dataset.partnerAsk !== partnerId && (row.offsetTop + row.offsetHeight / 2 < top || row.offsetTop + row.offsetHeight / 2 > bottom));
    const next = hidden ? { id: hidden.dataset.partnerAsk!, up: hidden.offsetTop < top } : null;
    setAhead((current) => current?.id === next?.id && current?.up === next?.up ? current : next);
  };
  useLayoutEffect(lookAhead, [ids, partnerId, partners]);

  const rowOf = (id: string | null): HTMLElement | null => listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(domId(id))}`) ?? null;
  const move = (id: string | null): void => {
    setActive(id);
    if (id === ids[0]) listRef.current?.scrollTo({ top: 0 });
    else rowOf(id)?.scrollIntoView({ block: "nearest" });
  };
  const pick = (id: string | null, byKey: boolean): void => onPick(id, rowOf(id)?.querySelector(".companion-partner-row-face") ?? null, byKey);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
    if (event.key === "Enter") {
      if (event.repeat || chosen === undefined) return;
      event.stopPropagation();
      if (!composing) event.preventDefault();
      pick(chosen, true);
      return;
    }
    if (composing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) setQuery("");
      else onClose(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      onClose(true);
      return;
    }
    const at = chosen === undefined ? -1 : ids.indexOf(chosen);
    const last = ids.length - 1;
    const next = { ArrowDown: at >= last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1, PageDown: Math.min(last, at + 6), PageUp: Math.max(0, at - 6) }[event.key];
    if (next === undefined || last < 0) return;
    event.preventDefault();
    move(ids[next]!);
  };

  return (
    <div className="companion-partner-list" data-open={open || undefined} inert={!open} onKeyDown={onKeyDown}>
      <div ref={faceRef} className="companion-partner-list-face">
        <label className="companion-partner-find">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.6" /><path d="m13.5 13.5-2.6-2.6" /></svg>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="companion-partner-options"
            aria-activedescendant={chosen === undefined ? undefined : domId(chosen)}
            aria-label={text.find}
            placeholder={text.find}
            autoComplete="off"
            spellCheck={false}
            value={query}
            data-testid="companion-partner-find"
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(undefined);
              listRef.current?.scrollTo({ top: 0 });
            }}
          />
        </label>
        <div ref={listRef} id="companion-partner-options" className="companion-partner-options" role="listbox" aria-label={text.list} onScroll={lookAhead}>
          {ids.map((id, index) => {
            const partner = id === null ? null : byId.get(id) ?? null;
            const state = id === partnerId ? null : partner?.state ?? null;
            const note = id === partnerId ? text.current : state === "ask" && partner?.members ? text.paused : state && state !== "idle" ? text[state] : id !== null && drafts.has(id) ? text.draft : "";
            return (
              <div
                key={id ?? "admiral"}
                id={domId(id)}
                role="option"
                aria-selected={id === partnerId}
                className={`companion-partner-row${id === chosen ? " is-active" : ""}${id === null ? " is-admiral" : ""}`}
                data-testid="companion-partner-option"
                data-partner-id={id ?? "admiral"}
                data-partner-ask={state === "ask" ? id ?? undefined : undefined}
                style={{ "--partner-row": Math.min(index, 9) } as CSSProperties}
                onPointerMove={() => { if (id !== chosen) setActive(id); }}
                onClick={() => pick(id, false)}
              >
                <span className="companion-partner-row-face">
                  {partner ? <PartnerFace partner={partner} size={32} /> : <AdmiralAvatar {...admiralFace} size={32} decorative testId="companion-partner-admiral" />}
                </span>
                <b>{partner?.name ?? admiralName}</b>
                {partner ? <MachineChip server={partner.server} /> : null}
                {partner?.members ? <span className="companion-partner-row-count">{text.people(partner.members.length)}</span> : null}
                <span className="companion-partner-row-last">{partner?.last}</span>
                <span key={note} className={`companion-partner-row-note${state ? ` is-${state}` : ""}`}>{note}</span>
              </div>
            );
          })}
          {ids.length === 0 ? <p className="companion-partner-none">{text.none}</p> : null}
        </div>
        {ahead && byId.has(ahead.id) ? (
          <button type="button" className="companion-partner-ahead" onClick={() => { move(ahead.id); inputRef.current?.focus({ preventScroll: true }); }}>
            {ahead.up ? "↑" : "↓"} {askText(byId.get(ahead.id)!, text)}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 대화 위에 뜬 상대의 아바타와 이름표. 아바타는 상대를 바꾸고, 이름표는 그 상대의 컨텍스트를 연다.
 * 왼쪽에는 제독에게 돌아가는 별이, 오른쪽에는 답을 기다리거나 새 답을 남긴 사령관 한 명이 선다.
 */
export function CompanionPartnerHeader({ language, partnerId, partners, commander, backToFlow, backToFeed = false, origin = null, flightRef, session, memberSessions, admiralFace, admiralWaiting, onPick, onBack }: {
  readonly language: AdmiralLanguage;
  /** 지금 상대. 제독이면 `null`이고, 지휘관이면 `commanderKey`다. */
  readonly partnerId: string | null;
  readonly partners: readonly CompanionPartner[];
  readonly commander: CompanionCommander | null;
  readonly backToFlow: boolean;
  /** 전체 채팅에서 얼굴을 눌러 왔다. 돌아가는 자리에 제독 대신 그 그림이 선다. */
  readonly backToFeed?: boolean;
  /** 이 대화를 연 화면. 있으면 제독 대신 그리로 돌아가고, 제독과 말하는 중에도 돌아갈 길이 선다. */
  readonly origin?: PartnerOrigin | null;
  /** 이 머리 밖에서 상대를 바꾸기 직전에 부른다. 지금의 얼굴이 돌아가는 자리로 물러난다. */
  readonly flightRef: RefObject<((source: Element | null) => void) | null>;
  readonly session: ContextRailSession;
  /** 태스크포스에 있는 사령관마다의 컨텍스트. 이름표가 한꺼번에 펼친다. */
  readonly memberSessions: readonly ContextRailSession[] | undefined;
  readonly admiralFace: AdmiralAvatarProps;
  /** 제독 쪽에 사람이 볼 일이 있다. 사령관과 말하는 동안에도 놓치지 않게 한다. */
  readonly admiralWaiting: boolean;
  readonly onPick: (id: string | null, byKey: boolean, apply: () => void, fromQuestion: boolean) => void;
  readonly onBack: (byKey: boolean, apply: () => void) => void;
}) {
  const text: Text = TEXT[language === "ko" ? "ko" : "en"];
  const admiralName = getAdmiralT(language)("admiral.name");
  const rowRef = useRef<HTMLDivElement | null>(null);
  const avatarRef = useRef<HTMLButtonElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  /** `closing`은 줄어드는 동안만 남는다. */
  const [list, setList] = useState<"open" | "closing" | null>(null);
  const admiralDesktop = useAdmiralDesktop();
  const outCommodores = useOutCommodores();
  const [desktopMenu, setDesktopMenu] = useState<{ readonly anchor: DOMRect; readonly opener: HTMLElement | null } | null>(null);
  const isAdmiralHead = partnerId === null;
  const desktopHover = useAdmiralDesktopHover(admiralDesktop.available && isAdmiralHead, list !== null || desktopMenu !== null);
  const openDesktopMenu = (event: MouseEvent<HTMLElement>): void => {
    if (!admiralDesktop.available) return;
    event.preventDefault();
    event.stopPropagation();
    desktopHover.close();
    setDesktopMenu({ anchor: new DOMRect(event.clientX, event.clientY, 0, 0), opener: event.currentTarget });
  };
  const flight = usePartnerFlight(rowRef, avatarRef, backRef);
  useRiseFromWelcome(rowRef, avatarRef);
  const partner = partners.find(({ id }) => id === partnerId);
  // 목록에 아직 없는 상대(머신이 늦게 붙을 때)를 제독이라 부르지 않는다.
  const name = commander?.title ?? partner?.name ?? (partnerId === null ? admiralName : session.name);
  const wayBack = origin?.label ?? (backToFlow ? text.backToFlow : null);
  const feed = partners.find((one) => one.fleetFeed);
  const toFeed = backToFeed && !wayBack && feed !== undefined;
  const backLabel = wayBack ?? (toFeed ? text.backToFeed(feed.name) : admiralWaiting ? text.backWaiting : text.back);
  useLayoutEffect(() => {
    flightRef.current = flight.prepare;
    return () => { flightRef.current = null; };
  });

  const close = (refocus: boolean): void => {
    setList((current) => current === "open" ? "closing" : current);
    if (refocus) avatarRef.current?.focus({ preventScroll: true });
  };
  const pick = (id: string | null, source: Element | null, byKey: boolean, fromQuestion = false): void => {
    onPick(id, byKey, () => {
      if (id !== partnerId) flight.prepare(source);
      close(false);
    }, fromQuestion);
  };
  const shownPartner = useRef(partnerId);
  useLayoutEffect(() => {
    if (shownPartner.current === partnerId) return;
    const before = shownPartner.current;
    shownPartner.current = partnerId;
    // 있던 얼굴이 돌아가는 자리에 서면 그리로, 아니면 제자리에서 물러난다.
    flight.launch(partnerId !== null && before === null);
  });

  // 목록 밖을 누르면 접는다. 누른 것은 막지 않는다.
  useEffect(() => {
    if (list !== "open") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && (target.closest(".companion-partner-list") || avatarRef.current?.contains(target))) return;
      close(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [list]);

  const callers = useMemo(() => orderPartners(partners.filter(({ id, state, fleetFeed }) => id !== partnerId && !fleetFeed && (state === "ask" || state === "new"))), [partnerId, partners]);
  // 가리키는 동안에는 바꾸지 않아 엉뚱한 사람을 누르지 않게 한다.
  const pointed = useRef<string | null>(null);
  const [, release] = useState(0);
  const caller = callers.find(({ id }) => id === pointed.current) ?? callers[0];
  const headAway = isAdmiralHead ? admiralDesktop.away : !commander && isPartnerAway(outCommodores, partner);
  const callerAway = isPartnerAway(outCommodores, caller);
  const changeLabel = commander ? text.changeCommander(name) : text.change(name);
  const callText = caller ? caller.state === "ask" ? askText(caller, text) : text.replied(caller.name) : "";

  return (
    <div className="companion-partner-host" data-list={list === "open" || undefined} data-testid="companion-partner-header">
      <div ref={rowRef} className="companion-partner conversation-avatar-header">
        {partnerId !== null || origin || toFeed ? (
          <button
            ref={backRef}
            type="button"
            className="companion-partner-side is-back"
            aria-label={backLabel}
            title={backLabel}
            data-testid="companion-partner-back"
            data-back-to={origin ? "origin" : backToFlow ? "flow" : toFeed ? "feed" : "admiral"}
            data-out-away={admiralDesktop.away && !toFeed ? "" : undefined}
            onContextMenu={toFeed ? undefined : openDesktopMenu}
            onClick={(event) => {
              if (!wayBack) { pick(toFeed ? feed.id : null, event.currentTarget, event.detail === 0); return; }
              onBack(event.detail === 0, () => {
                flight.prepare(null);
                close(false);
              });
            }}
          >
            {toFeed ? <FeedFace partner={feed} size={38} /> : origin ? <span className="companion-partner-feed is-place" aria-hidden="true">{origin.icon}</span> : <AdmiralAvatar {...admiralFace} size={38} decorative testId="companion-partner-back-avatar" />}
            {backToFlow && !origin ? <span className="companion-partner-flow" aria-hidden="true"><FlowGlyph /></span> : null}
            {admiralWaiting && !wayBack && !toFeed ? <i className="companion-partner-mark is-ask" aria-hidden="true" /> : null}
          </button>
        ) : null}
        {admiralDesktop.available && isAdmiralHead ? (
          <AdmiralDesktopHoverPicker
            open={desktopHover.open}
            isOut={admiralDesktop.isOut}
            language={language}
            pickerProps={desktopHover.pickerProps}
            onAction={() => {
              desktopHover.close();
              admiralDesktop.toggle(avatarRef.current);
            }}
          />
        ) : null}
        <button
          ref={avatarRef}
          type="button"
          className="companion-partner-avatar"
          aria-haspopup="listbox"
          aria-expanded={list === "open"}
          aria-label={changeLabel}
          title={changeLabel}
          data-testid="companion-partner-avatar"
          data-out-away={headAway ? "" : undefined}
          {...(isAdmiralHead ? desktopHover.triggerProps : {})}
          onContextMenu={isAdmiralHead ? openDesktopMenu : undefined}
          onClick={() => {
            desktopHover.close();
            if (list === "open") close(true);
            else setList("open");
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" || list === "open") return;
            event.preventDefault();
            desktopHover.close();
            setList("open");
          }}
        >
          <span key={partnerId ?? "admiral"} className="companion-partner-face">
            {partnerId === null
              ? <AdmiralAvatar {...admiralFace} size={AVATAR_PX} decorative testId="admiral-header-avatar" />
              : commander ? <CommanderFace commander={commander} size={AVATAR_PX} />
              : partner ? <PartnerFace partner={partner} size={AVATAR_PX} /> : null}
          </span>
        </button>
        {partner?.fleetFeed ? (
          // 여러 대화를 모은 것이라 얼마나 찼는지 가리킬 것이 없다. 이름과 몇 명인지만 선다.
          <span key={partnerId} className="conversation-pill conversation-avatar-pill avatar-context-trigger companion-partner-plate" style={taskforceAccent}>
            <span className="conversation-pill-details">
              <span className="conversation-pill-title is-avatar-tone">{partner.name}</span>
              <span className="conversation-pill-sub avatar-context-count">· {text.people(partner.members?.length ?? 0)}</span>
            </span>
          </span>
        ) : <AvatarContextPill
          key={partnerId ?? "admiral"}
          session={session}
          members={memberSessions}
          tone={memberSessions ? taskforceAccent : undefined}
          avatarKey={partnerId === null || memberSessions ? null : commander ? objectiveRecordAvatarKey(commander.objectiveId) : commodoreAvatarKey(partnerId)}
          titleTone={partnerId !== null}
          titleMark={commander ? <SwarmGlyph mode={commander.mode} /> : null}
          titleEnd={<MachineChip server={(commander ?? partner)?.server ?? null} />}
        />}
        {caller ? (
          <div
            key={caller.id}
            className="companion-partner-side is-wait"
            onPointerEnter={() => { pointed.current = caller.id; }}
            onPointerLeave={() => { pointed.current = null; release((n) => n + 1); }}
          >
            <button
              type="button"
              aria-label={callText}
              title={callText}
              data-testid="companion-partner-waiting"
              data-out-away={callerAway ? "" : undefined}
              onClick={(event) => pick(caller.id, event.currentTarget, event.detail === 0, caller.state === "ask")}
            >
              <span className="companion-partner-face">
                <PartnerFace partner={caller} size={38} />
              </span>
              <i className={`companion-partner-mark is-${caller.state}`} aria-hidden="true">{caller.state === "ask" ? "?" : null}</i>
            </button>
            {callers.length > 1 ? (
              <button type="button" className="companion-partner-more" aria-label={text.more(callers.length - 1)} title={text.more(callers.length - 1)} onClick={() => setList("open")}>+{callers.length - 1}</button>
            ) : null}
          </div>
        ) : null}
      </div>
      {list ? (
        <PartnerList
          open={list === "open"}
          onGone={() => setList((current) => current === "closing" ? null : current)}
          partners={partners}
          partnerId={partnerId}
          admiralName={admiralName}
          admiralFace={admiralFace}
          text={text}
          seedRef={avatarRef}
          onPick={pick}
          onClose={close}
        />
      ) : null}
      {desktopMenu && admiralDesktop.available ? (
        <AdmiralDesktopMenu
          anchor={desktopMenu.anchor}
          opener={desktopMenu.opener}
          isOut={admiralDesktop.isOut}
          language={language}
          onToggle={() => admiralDesktop.toggle(desktopMenu.opener ?? avatarRef.current)}
          onClose={() => setDesktopMenu(null)}
        />
      ) : null}
      <span className="companion-partner-status" role="status">{commander ? text.nowCommander(name) : partner ? partner.fleetFeed ? text.nowFeed(name) : partner.members ? text.nowRoom(name, partner.members.length) : text.now(name) : ""}</span>
    </div>
  );
}
