/**
 * 작전 입안의 갑판. 콘솔, 바탕화면, 더 월드가 이 부품 하나를 함께 쓴다.
 *
 * 퀵 입력 카드가 그 자리에서 넓어져 배가 되고, 제독과 사령관이 윗변에 올라선다. 서 있는 순서가 곧 떠나는 순서다.
 * 말은 머리 위에, 사람이 정할 것은 늘 갑판 안 같은 자리에 둔다. 입안은 서버에 있어 접었다 펴도 그대로 이어진다.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { AdmiralPlan, AdmiralPlanEdit, AdmiralPlanLine, AdmiralPlanShip } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  ADMIRAL_DECK_BRIDGE, ADMIRAL_DECK_SHORT,
  ADMIRAL_WAYS_SIZE,
  admiralWaysWidth,
  computeAdmiralDeckSpot,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { AVATAR_HOP_FOLD_MS, createAvatarHop, type AvatarHopHandle, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";
import { MongleAvatar } from "../../../../foundation/ui/mongle-avatar.js";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { AdmiralWaysBox, createAdmiralWaysTracker, type AdmiralWaysTracker } from "../../../companion/client/admiral-ways.js";
import { OPEN_MODELS_PAGE_EVENT } from "../../../models/client/models-page-nav.js";
import { getCompanionT } from "../../../companion/client/i18n.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { AdmiralAvatar } from "../admiral-avatar.js";
import { AdmiralComposerNotices, AdmiralComposerRow, useAdmiralComposer } from "../admiral-composer.js";
import {
  closeAdmiralPlan,
  editAdmiralPlan,
  focusAdmiralComposer,
  launchAdmiralPlan,
  sendAdmiralMessage,
  setAdmiralComposing,
  undoAdmiralPlan,
  useAdmiralSnapshot,
} from "../admiral-state.js";
import { formatAdmiralTurnFailure, getAdmiralT, needsAdmiralSignIn, type AdmiralLanguage } from "../i18n.js";
import { AdmiralComposerRing, type AdmiralComposerRingHandle } from "../ring/admiral-composer-ring.js";
import { deckT, type DeckCopyKey } from "./deck-copy.js";
import { crewIdOf, deckFailure, deckQuestion, deckReady, deckRound, deckTalk, deckWaves, deckWidth, heldShips, HELD, isOlderPlan, PLUS, withoutQuestion, type DeckColumn } from "./deck-model.js";
import { DeckSail } from "./deck-sail.js";
import { usePlanCrew, type PlanCrew } from "./use-plan-crew.js";
import "./admiral-deck.css";

const FACE_PX = 46;
/** 말하는 사람을 바라보는 시간. */
const LISTEN_MS = 2_600;
const SLOW_MS = 25_000;
/** 위에서 이만큼은 창 제목과 월드의 메뉴 줄이 쓴다. */
const TALK_TOP = 60;
/** 끄는 커서가 이만큼 벗어나면 다른 화면으로 넘긴다. */
const CROSS_PX = 8;
const CROSS_AGAIN_MS = 250;
/** 1진이 한 번 뛰고, 갑판을 따라 떠난다. */
const CRY_MS = 1_300;
const SAIL_MS = 1_500;
const EASE = "cubic-bezier(.3,.7,.2,1)";

const ERRORS: Readonly<Record<string, DeckCopyKey>> = {
  plan_changed: "errorChanged",
  proposal_expired: "errorExpired",
  plan_empty: "errorEmpty",
  plan_goal_open: "errorGoalOpen",
  nothing_to_undo: "errorNothing",
};

type Pane =
  | { readonly kind: "call" | "log" | "cancel" }
  | { readonly kind: "ship" | "swap"; readonly shipId: string };

type Drop = { readonly hold: true } | { readonly wave: number };

export interface AdmiralDeckProps {
  readonly language: AdmiralLanguage;
  /** 뒤에 깔린 화면의 밝기. 월드에서는 콘솔 테마가 아니라 하늘 시간대다. */
  readonly tone: "dark" | "light";
  readonly open: boolean;
  /** 제독이 걸어 다니는 자리의 크기. 갑판은 이 안에 선다. */
  readonly area: { readonly width: number; readonly height: number };
  /** 제독이 서 있던 자리. 여기서 뛰어오르고, 접으면 돌아간다. */
  readonly anchor: CompanionPlacementAnchor | null;
  /** 퀵 입력에서 넓어졌으면 그 카드의 자리. */
  readonly from?: CompanionBounds | null | undefined;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 접는 움직임이 끝났다. 화면 위의 제독이 이어 선다. */
  readonly onGone: () => void;
  readonly onOpenFlow?: (() => void) | undefined;
  readonly onOpenConsole?: (() => void) | undefined;
  /**
   * 제독을 끌어 갑판째 옮겼다. 호스트는 `anchor`를 그 자리로 바꾼다. `dragging`이면 아직 끄는 중에 `area`를 벗어났다는 뜻이고,
   * 이어 갈 화면이 있을 때만 `area`와 `anchor`를 그 화면의 것으로 바꾼다.
   */
  readonly onMove?: ((anchor: CompanionPlacementAnchor, dragging: boolean) => void) | undefined;
  /** 창째 다른 화면으로 옮겨 가는 곳에서만 준다. `area`의 화면 좌표와, 화면 좌표를 이 안의 px로 바꾸는 배율이다. */
  readonly onScreen?: { readonly x: number; readonly y: number; readonly scale: number } | undefined;
}

function useCalm(): boolean {
  const light = useDeviceDisplaySettingsStore().state?.lightMotion === true;
  const [system, setSystem] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return undefined;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const listen = (): void => setSystem(query.matches);
    query.addEventListener("change", listen);
    return () => query.removeEventListener("change", listen);
  }, []);
  return light || system;
}

/** 한 번에 멀리 뛴 손도 놓치지 않게 누를 때부터 붙잡는다. */
function holdPointer(event: PointerEvent<HTMLElement>): void {
  try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 이미 끝난 누름 */ }
}

function CrewFace({ crew, size = FACE_PX, thinking = false, resting = false }: {
  readonly crew: PlanCrew;
  readonly size?: number;
  readonly thinking?: boolean;
  readonly resting?: boolean;
}) {
  return (
    <MongleAvatar
      base={crew.base}
      tone={crew.tone}
      hat={crew.hat}
      role="commodore"
      state={thinking ? "running" : resting ? "ended" : "idle"}
      activity={thinking ? "think" : null}
      size={size}
      label={crew.name}
      decorative
      hideBadge={crew.kind === "taskforce"}
    />
  );
}

const Dots = () => <span className="admiral-deck-dots" aria-hidden="true"><i /><i /><i /></span>;

/** 아직 다 온 말이 아니다. 끝나면 `talk`에 같은 말이 남는다. */
interface ShownLine {
  readonly id: string;
  readonly by: AdmiralPlanLine["by"];
  readonly crewId?: string | undefined;
  /** 사람이 한 사령관에게 한 말은 그 사령관 위에 뜬다. */
  readonly to?: string | undefined;
  readonly text: string;
  readonly failed?: boolean;
}

export function AdmiralDeck({ language, tone, open, area, anchor, from = null, onTalk, onGone, onOpenFlow, onOpenConsole, onMove, onScreen }: AdmiralDeckProps) {
  const t = useMemo(() => deckT(language), [language]);
  const snap = useAdmiralSnapshot();
  const calm = useCalm();
  // 접히는 동안 바탕화면의 창은 제독 상태를 먼저 놓는다. 사령관의 이름과 모습은 마지막 것을 쓴다.
  const lastState = useRef(snap.state);
  if (snap.state) lastState.current = snap.state;
  const crew = usePlanCrew(lastState.current);
  const composer = useAdmiralComposer(language);

  // ── 입안 ──
  const live = snap.state?.planning ?? null;
  const [launching, setLaunching] = useState<{ readonly plan: AdmiralPlan; readonly step: "ask" | "cry" | "go" } | null>(null);
  const kept = useRef<AdmiralPlan | null>(null);
  if (live) kept.current = live;
  // 접거나 떠나는 동안에는 마지막 모습을 그대로 둔다. 서버는 개시를 받으면 입안부터 비운다.
  const plan = launching?.plan ?? live ?? (open ? null : kept.current);
  const sailing = launching !== null && launching.step !== "ask";
  const waitingFirst = snap.sending || snap.planWaitingSince !== null;
  useEffect(() => {
    if (!open || !snap.loaded || live || launching || waitingFirst) return;
    // 첫 줄이 가지 못했으면 쓰던 입력창으로 돌아가 까닭과 글을 보인다. 아니면 다른 화면에서 취소하거나 개시한 것이다.
    onTalk(snap.error && !kept.current ? { type: "chat", mode: "plan" } : { type: "planning", on: false });
  }, [launching, live, onTalk, open, snap.error, snap.loaded, waitingFirst]);

  const [hint, setHint] = useState<readonly AdmiralPlanShip[] | null>(null);
  const [pane, setPane] = useState<Pane | null>(null);
  const [spread, setSpread] = useState(1);
  const ships = hint ?? plan?.ships ?? [];
  const held = heldShips(plan);
  const waves = useMemo(() => deckWaves(ships), [ships]);
  const talk = useMemo(() => deckTalk(plan, snap.transcript), [plan, snap.transcript]);
  const question = deckQuestion(plan, talk);
  /** 1.374 이하의 서버는 사령관에게 직접 말하기와 부르기를 모른다. 둘 다 제독에게 말로 부탁한다. */
  const older = plan !== null && isOlderPlan(plan);
  const options = plan?.proposal?.options ?? [];
  useEffect(() => { setHint(null); }, [plan?.rev, plan?.proposal?.id]);

  const paneShip = pane && "shipId" in pane ? plan?.ships.find((ship) => ship.id === pane.shipId) ?? plan?.aside.find((ship) => ship.id === pane.shipId) ?? null : null;
  const setAside = paneShip !== null && !plan?.ships.includes(paneShip);
  useEffect(() => { if (pane && "shipId" in pane && !paneShip) setPane(null); }, [pane, paneShip]);

  // ── 자리 ──
  const width = deckWidth(plan);
  const spot = useMemo(() => computeAdmiralDeckSpot(area, anchor, width), [anchor, area, width]);
  const [settled, setSettled] = useState(false);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const place = settled || !from ? { x: spot.x, y: spot.y, width: spot.width } : from;
  const starSize = Math.round((anchor?.actorSize ?? 45) * 1.63);

  const rootRef = useRef<HTMLElement | null>(null);
  const hullRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const talkRef = useRef<HTMLDivElement | null>(null);
  const starRef = useRef<HTMLButtonElement | null>(null);
  const ringRef = useRef<AdmiralComposerRingHandle | null>(null);
  const [height, setHeight] = useState(from?.height ?? 80);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return undefined;
    const measure = (): void => setHeight(Math.ceil(body.offsetHeight));
    measure();
    // 그리기 전에 바로 반영한다. 늦으면 늘어난 글이 한 장 동안 카드 밖에 보인다.
    const sizes = new ResizeObserver(() => flushSync(measure));
    sizes.observe(body);
    return () => sizes.disconnect();
  }, []);
  // 카드는 늦게 자라므로, 그동안 안쪽 글이 카드 밖으로 비치지 않게 자라는 만큼만 보인다.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const hull = hullRef.current;
    if (!body || !hull || calm || !settled || typeof body.animate !== "function") return undefined;
    const hidden = height - Number.parseFloat(getComputedStyle(hull).height);
    if (!(hidden > 2)) return undefined;
    const easing = getComputedStyle(hull).getPropertyValue("--ease-spring").trim() || EASE;
    const growing = body.animate([{ clipPath: `inset(-600px -200px ${hidden}px)` }, { clipPath: "inset(-600px -200px 0px)" }], { duration: 300, easing });
    return () => growing.cancel();
  }, [calm, height, settled]);

  // ── 제독 ── 화면 위의 제독이 있던 자리에서 뛰어오르고, 접으면 돌아간다.
  const [dragged, setDragged] = useState<{ readonly dx: number; readonly dy: number } | null>(null);
  const starSpot = useRef<AvatarHopSpot>({ x: spot.star.x, y: spot.star.y, size: starSize });
  starSpot.current = { x: spot.star.x, y: spot.star.y, size: starSize };
  const hopRef = useRef<AvatarHopHandle | null>(null);
  const homeSpot = useCallback((): AvatarHopSpot | null => {
    if (!anchor) return null;
    return { x: anchor.x, y: anchor.y + (anchor.actorSize ?? 45) * 0.42, size: starSize };
  }, [anchor, starSize]);
  const homeSpotRef = useRef(homeSpot);
  homeSpotRef.current = homeSpot;
  const fromRef = useRef(from);
  fromRef.current = from;
  const spotOffsetRef = useRef({ x: spot.x, y: spot.y });
  spotOffsetRef.current = { x: spot.x, y: spot.y };
  const calmRef = useRef(calm);
  calmRef.current = calm;
  useLayoutEffect(() => {
    const star = starRef.current;
    if (!star) return undefined;
    const hop = createAvatarHop(star, { base: () => starSpot.current });
    hopRef.current = hop;
    const home = homeSpotRef.current();
    if (home) {
      // 퀵 입력에서 넓어질 때는 갑판이 아직 카드 자리에 있다. 그만큼 덜 내려와야 제독이 서 있던 곳에서 뛴다.
      const card = fromRef.current;
      const start = card
        ? { x: home.x - (card.x - spotOffsetRef.current.x), y: home.y - (card.y - spotOffsetRef.current.y), size: home.size }
        : home;
      hop.start({ from: start, to: () => starSpot.current, kind: "hop", rest: "auto", reducedMotion: calmRef.current });
    }
    return () => {
      hop.dispose();
      if (hopRef.current === hop) hopRef.current = null;
    };
  }, []);
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  useEffect(() => {
    if (open) {
      focusAdmiralComposer();
      return undefined;
    }
    setPane(null);
    // 접은 뒤의 퀵 입력은 제독과의 보통 대화다.
    if (kept.current) setAdmiralComposing("chat");
    if (homeSpotRef.current()) {
      hopRef.current?.start({ to: () => homeSpotRef.current(), kind: "fold", rest: "hold", reducedMotion: calm });
    }
    const timer = window.setTimeout(() => goneRef.current(), calm ? 0 : AVATAR_HOP_FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [calm, open]);

  // ── 말 ──
  const streaming = snap.live.text && plan && snap.live.planId === plan.id && !snap.live.reportDelegationIds?.length ? snap.live.text : null;
  const round = useMemo(() => deckRound(talk), [talk]);
  const thinking = new Set(round.flatMap((line) => line.status === "thinking" && line.commodoreId ? [line.commodoreId] : []));
  const lines: ShownLine[] = round.flatMap((line): ShownLine[] => {
    if (line.status === "thinking") return [];
    const text = line.by === "admiral" ? withoutQuestion(line.text, question) : line.text;
    if (!text && line.status !== "failed") return [];
    return [{ id: line.id, by: line.by, crewId: line.commodoreId, ...(line.by === "person" && line.to ? { to: line.to } : {}), text, ...(line.status === "failed" ? { failed: true } : {}) }];
  });
  if (streaming) lines.push({ id: "live", by: "admiral", text: streaming });
  const admiralThinks = open && !streaming && !sailing && thinking.size === 0 && (waitingFirst || snap.state?.run.phase === "turn");
  const lastLine = lines.at(-1);
  const talkerKey = lastLine && lastLine.by !== "person" ? lastLine.crewId ?? "admiral" : null;
  const [talker, setTalker] = useState<string | null>(null);
  useEffect(() => {
    setTalker(talkerKey);
    if (!talkerKey) return undefined;
    const timer = window.setTimeout(() => setTalker(null), LISTEN_MS);
    return () => window.clearTimeout(timer);
  }, [lastLine?.id, talkerKey]);
  const busy = admiralThinks || thinking.size > 0;
  const [waysOpen, setWaysOpen] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!busy) return undefined;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [busy, round.length]);

  // ── 줄 ── 폭이 모자라면 한 진만 펴고 나머지는 겹쳐 세운다.
  const room = spot.width - ADMIRAL_DECK_BRIDGE - PLUS - 28 - held.length * HELD;
  const crewCount = waves.reduce((sum, { columns }) => sum + columns.length, 0);
  const crowded = waves.length > 1 && crewCount * 92 + waves.length * 18 > room;
  const front = waves.find(({ wave }) => wave === spread) ?? waves[0];
  const stack = room < 420 ? 52 : 74;
  const tight = crowded && front !== undefined && (room - (waves.length - 1) * (stack + 10)) / front.columns.length < 66;
  const seenWaves = useRef(new Map<string, number>());
  useEffect(() => {
    // 막 바뀐 사람이 접힌 진에 있으면 그 진을 편다.
    const before = seenWaves.current;
    const moved = plan?.ships.find((ship) => before.size > 0 && before.get(ship.id) !== ship.wave);
    if (moved) setSpread(moved.wave);
    seenWaves.current = new Map((plan?.ships ?? []).map((ship) => [ship.id, ship.wave]));
  }, [plan?.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 말풍선과 고개가 향할 자리. 갑판 폭에 대한 비율이다. */
  const [centers, setCenters] = useState<Readonly<Record<string, number>>>({});
  const lastSpots = useRef<ReadonlyMap<string, { readonly x: number; readonly w: number; readonly crewId: string }> | null>(null);
  const [gone, setGone] = useState<readonly { readonly key: string; readonly crewId: string; readonly x: number; readonly w: number }[]>([]);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const now = new Map<string, { x: number; w: number; crewId: string }>();
    const next: Record<string, number> = { admiral: (spot.star.x - spot.x) / spot.width, person: 0.5 };
    for (const element of row.querySelectorAll<HTMLElement>("[data-deck-column]")) {
      const { deckColumn: key = "", deckCrew: crewId = "" } = element.dataset;
      const box = { x: element.offsetLeft + (element.closest<HTMLElement>("[data-deck-wave]")?.offsetLeft ?? 0), w: element.offsetWidth, crewId };
      now.set(key, box);
      if (crewId && !(crewId in next)) next[crewId] = (box.x + box.w / 2) / spot.width;
    }
    setCenters((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    const before = lastSpots.current;
    lastSpots.current = now;
    if (!before || calm) return;
    // 자리를 옮긴 사령관은 걸어서 가고, 빠진 사령관은 갑판 아래로 내려간다.
    for (const element of row.querySelectorAll<HTMLElement>("[data-deck-column]")) {
      const key = element.dataset.deckColumn ?? "";
      const old = before.get(key);
      const to = now.get(key);
      if (!old || !to || typeof element.animate !== "function") continue;
      const dx = old.x + old.w / 2 - to.x - to.w / 2;
      if (Math.abs(dx) <= 2) continue;
      const duration = Math.min(620, 260 + Math.abs(dx));
      element.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration, easing: EASE });
      if (Math.abs(dx) > 30) {
        element.querySelector(".admiral-deck-hop")?.animate([0, -7, 0, -7, 0].map((y) => ({ transform: `translateY(${y}px)` })), { duration });
      }
    }
    if (hint) return;
    const left = [...before].flatMap(([key, box]) => !now.has(key) && box.crewId && !key.includes("@") && ![...now.values()].some(({ crewId }) => crewId === box.crewId)
      ? [{ ...box, key: `${key}-${plan?.rev ?? 0}` }] : []);
    if (!left.length) return;
    setGone((current) => [...current, ...left]);
    window.setTimeout(() => setGone((current) => current.filter((item) => !left.includes(item))), 420);
  });
  // 맨 위의 말은 창 제목이나 월드의 메뉴 줄에 닿기 전에 흐려진다.
  const talkLift = waysOpen ? 68 : thinking.size ? 50 : 33;
  const maxTalk = Math.max(80, Math.min(330, spot.y - talkLift - TALK_TOP));
  useLayoutEffect(() => { if (talkRef.current) talkRef.current.scrollTop = talkRef.current.scrollHeight; }, [lines.length, streaming, maxTalk, centers]);

  // ── 하는 일 ──
  const edit = useCallback((change: AdmiralPlanEdit) => {
    if (!plan) return;
    setHint(null);
    setPane(null);
    void editAdmiralPlan(plan.id, plan.rev, change);
    focusAdmiralComposer();
  }, [plan]);
  const show = (next: Pane): void => {
    setHint(null);
    setPane((current) => JSON.stringify(current) === JSON.stringify(next) ? null : next);
  };
  const paneRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = paneRef.current;
    if (!pane || !element) return;
    element.focus({ preventScroll: true });
    if (pane.kind === "log") element.scrollTop = element.scrollHeight;
  }, [pane]);
  const targetOf = (id: string) => crew.of(id).kind === "taskforce" ? { taskforceId: id } : { commodoreId: id };
  const goalOpen = plan?.ships.some((ship) => ship.goalOpen) === true;
  // 제독이 답하지 못하고 끝나면 까닭과 할 일을 여기서 보인다. 바탕화면과 월드에는 대화 기록이 함께 보이지 않는다.
  const failure = open && !busy && !sailing && !streaming ? deckFailure(plan, snap.transcript) : null;
  const ready = deckReady(plan, { talk, working: busy, failed: failure !== null });

  /** 개시 연출. 도는 동안 접고 다른 입안을 열면, 늦게 온 신호가 새 갑판을 닫지 않게 함께 거둔다. */
  const voyage = useRef<number[]>([]);
  const afloat = useRef(true);
  useEffect(() => {
    afloat.current = true;
    return () => { afloat.current = false; for (const timer of voyage.current) window.clearTimeout(timer); };
  }, []);
  const sail = async (): Promise<void> => {
    if (!plan || launching) return;
    setPane(null);
    setHint(null);
    // 서버가 응답 전에 입안부터 비워 방송하므로 누른 순간의 편성을 잡아 둔다.
    setLaunching({ plan, step: "ask" });
    const result = await launchAdmiralPlan(plan.id, plan.rev);
    if (!afloat.current) return;
    if (!result.ok) {
      setLaunching(null);
      return;
    }
    if (!calm) ringRef.current?.pulseBlast();
    setLaunching({ plan, step: "cry" });
    voyage.current = [
      window.setTimeout(() => setLaunching({ plan, step: "go" }), calm ? 500 : CRY_MS),
      window.setTimeout(() => onTalk({ type: "launched" }), (calm ? 500 : CRY_MS) + (calm ? 100 : SAIL_MS)),
    ];
  };

  // Esc는 열린 것부터 하나씩. 안쪽 목록과 메뉴가 먼저 듣는다. 마지막에 접는다.
  const composedAt = useRef(-Infinity);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    // macOS는 조합을 끝낸 Esc를 한 번 더 보낸다. 그 Esc로 접지 않는다.
    const composed = event.timeStamp - composedAt.current < 80;
    if (!composed && rootRef.current?.querySelector(".fc-unified-deck, .fc-composer-menu")) return;
    event.preventDefault();
    event.stopPropagation();
    if (composed) return;
    if (pane) {
      setPane(null);
      focusAdmiralComposer();
    } else if (!sailing) onTalk({ type: "close" });
  };
  const onAnswerKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!event.key.startsWith("Arrow") || !(event.target instanceof HTMLElement)) return;
    event.preventDefault();
    const next = /Down|Right/u.test(event.key) ? event.target.nextElementSibling : event.target.previousElementSibling;
    if (next instanceof HTMLElement) next.focus();
    else if (event.key === "ArrowDown") focusAdmiralComposer();
  };

  // ── 끌어서 순서 바꾸기 ── 갑판 밖에 놓으면 보류한다.
  const [drag, setDrag] = useState<{ readonly key: string; readonly dx: number; readonly dy: number; readonly to: Drop } | null>(null);
  const grip = useRef<{ readonly column: DeckColumn; readonly x: number; readonly y: number; readonly pointerId: number; moving: boolean; to: Drop } | null>(null);
  const suppressClick = useRef(false);
  const dropAt = (column: DeckColumn, x: number, y: number): Drop => {
    const deck = rootRef.current!.getBoundingClientRect();
    if ((y < deck.top - 96 || y > deck.top + 150) && (plan?.ships.length ?? 0) > 1) return { hold: true };
    const groups = [...rowRef.current!.querySelectorAll<HTMLElement>("[data-deck-wave]")].map((element) => ({ wave: Number(element.dataset.deckWave), box: element.getBoundingClientRect() }));
    const end = groups.at(-1);
    if (!end) return { wave: column.wave };
    const hit = groups.find(({ box }) => x >= box.left - 8 && x <= box.right + 8);
    if (hit) return { wave: hit.wave };
    if (x <= end.box.right) return { wave: groups[0]!.wave };
    // 마지막 진에 혼자 선 사람은 더 뒤로 갈 곳이 없다.
    const alone = column.wave === end.wave && plan?.ships.filter((ship) => ship.wave === end.wave).length === 1;
    return { wave: alone ? column.wave : end.wave + 1 };
  };
  const gripProps = (column: DeckColumn) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || column.again) return;
      grip.current = { column, x: event.clientX, y: event.clientY, pointerId: event.pointerId, moving: false, to: { wave: column.wave } };
      holdPointer(event);
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const held = grip.current;
      if (!held || held.column.key !== column.key || held.pointerId !== event.pointerId) return;
      const dx = event.clientX - held.x;
      const dy = event.clientY - held.y;
      if (!held.moving && Math.hypot(dx, dy) < 6) return;
      if (!held.moving) {
        held.moving = true;
        setPane(null);
      }
      held.to = dropAt(column, event.clientX, event.clientY);
      setDrag({ key: column.key, dx, dy, to: held.to });
    },
    onPointerUp() {
      const held = grip.current;
      grip.current = null;
      if (!held?.moving) return;
      setDrag(null);
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      const ship = held.column.ships[0];
      if (!ship) return;
      if ("hold" in held.to) edit({ op: "hold", shipId: ship.id });
      else if (held.to.wave !== ship.wave) edit({ op: "wave", shipId: ship.id, wave: held.to.wave });
      else focusAdmiralComposer();
    },
    onPointerCancel() {
      grip.current = null;
      setDrag(null);
    },
  });
  const press = (run: () => void) => (): void => { if (!suppressClick.current) run(); };

  // ── 제독에게서 펴지는 두 갈래 ── 콘솔과 바탕화면의 제독과 같은 규칙이다.
  const waysBox = useRef<HTMLDivElement | null>(null);
  const ways = useRef<AdmiralWaysTracker | null>(null);
  useEffect(() => {
    const tracker = createAdmiralWaysTracker({
      onChange: setWaysOpen,
      mayOpen: () => !starDrag.current?.moving,
      box: () => waysBox.current?.getBoundingClientRect() ?? null,
    });
    ways.current = tracker;
    const onMovePointer = (event: globalThis.PointerEvent): void => {
      if (event.pointerType === "touch" && event.buttons === 0) return;
      const onStar = event.target instanceof Node && starRef.current?.contains(event.target) === true;
      tracker.move({ x: event.clientX, y: event.clientY }, onStar, event.buttons !== 0);
    };
    const onUp = (): void => tracker.release();
    const onLeave = (): void => tracker.leave();
    window.addEventListener("pointermove", onMovePointer, { passive: true });
    window.addEventListener("pointerup", onUp);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMovePointer);
      window.removeEventListener("pointerup", onUp);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      tracker.dispose();
      ways.current = null;
    };
  }, []);
  const chooseWay = (run: () => void) => (): void => {
    ways.current?.close(true);
    run();
  };

  const starDrag = useRef<{ x: number; y: number; moving: boolean; askedAt: number; by: { readonly dx: number; readonly dy: number }; seen: Pick<PointerEvent, "clientX" | "clientY" | "screenX" | "screenY" | "pointerType"> } | null>(null);
  // 창이 옮겨 가도 Windows는 끄는 동안의 창 안 좌표를 옛 자리로 준다. 화면 좌표로 잰다. 터치의 화면 좌표는 창 안 좌표라 쓰지 않는다.
  const readCursor = ({ clientX, clientY, screenX, screenY, pointerType }: NonNullable<typeof starDrag.current>["seen"]): { readonly x: number; readonly y: number } => onScreen && pointerType !== "touch"
    ? { x: (screenX - onScreen.x) / onScreen.scale, y: (screenY - onScreen.y) / onScreen.scale }
    : { x: clientX, y: clientY };
  // 끄는 중에 다른 화면으로 넘어왔다. 그사이에도 커서는 움직였으니 마지막 자리를 새 화면에서 다시 읽는다.
  useLayoutEffect(() => {
    const start = starDrag.current;
    if (!start?.moving || !anchor) return;
    start.x = spot.star.x;
    start.y = spot.star.y;
    const cursor = readCursor(start.seen);
    start.by = { dx: cursor.x - spot.star.x, dy: cursor.y - spot.star.y };
    setDragged(start.by);
  }, [anchor?.x, anchor?.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const onStarDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    ways.current?.press({ x: event.clientX, y: event.clientY }, event.pointerType === "touch", () => { starDrag.current = null; suppressClick.current = true; });
    if (!onMove) return;
    holdPointer(event);
    starDrag.current = { ...readCursor(event), moving: false, askedAt: 0, by: { dx: 0, dy: 0 }, seen: event };
  };
  const onStarMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const start = starDrag.current;
    if (!start) return;
    start.seen = event;
    const { x, y } = readCursor(event);
    const dx = x - start.x;
    const dy = y - start.y;
    if (!start.moving && Math.hypot(dx, dy) < 6) return;
    if (!start.moving) {
      start.moving = true;
      ways.current?.close();
    }
    start.by = { dx, dy };
    setDragged(start.by);
    // 터치는 창이 옮겨 가면 자리를 놓친다. 놓을 때 한 번만 옮긴다.
    if (event.pointerType === "touch" || Math.max(-x, x - area.width, -y, y - area.height) < CROSS_PX || event.timeStamp - start.askedAt < CROSS_AGAIN_MS) return;
    start.askedAt = event.timeStamp;
    onMove?.({ ...(anchor ?? {}), x, y }, true);
  };
  const onStarUp = (): void => {
    const start = starDrag.current;
    starDrag.current = null;
    if (!start?.moving) return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    setDragged(null);
    onMove?.({ ...(anchor ?? {}), x: spot.star.x + start.by.dx, y: spot.star.y + start.by.dy - 18 }, false);
    focusAdmiralComposer();
  };

  // ── 그리기 ──
  const companionT = getCompanionT(language);
  const crewName = (id: string | undefined): string => id ? crew.of(id).name : t("admiral");
  const toneVar = (line: ShownLine): string => line.by === "admiral" ? "var(--identity-admiral-star-ink)" : line.crewId ? `var(--id-${crew.of(line.crewId).tone})` : "currentColor";
  const lean = (id: string): number => !talker || talker === id || centers[talker] === undefined || centers[id] === undefined ? 0 : Math.sign(centers[talker] - centers[id]) * 5;
  const goalsOf = (own: readonly AdmiralPlanShip[]): string => own.map((ship) => ship.goalOpen ? t("goalOpen") : ship.goal).join(", ");
  const taskCount = (columns: readonly DeckColumn[]): number => columns.reduce((sum, column) => sum + column.ships.length, 0);
  const waveNote = (wave: number): string => wave > 1 ? t("waveAfter", { prev: wave - 1 }) : t(waves.length > 1 ? "waveFirst" : crewCount > 1 ? "waveAll" : "waveOne");
  const failed = failure ? formatAdmiralTurnFailure(failure.entry.error, failure.entry.detail, language) : null;
  const retrying = failure?.entry.undelivered?.retrying === true;
  const errorKey = snap.planError ? ERRORS[snap.planError] : undefined;
  const alert = snap.planError
    ? errorKey ? t(errorKey) : formatAdmiralTurnFailure(snap.planError, undefined, language)
    : failed ? retrying ? getAdmiralT(language)("admiral.conversation.turnRetrying", { reason: failed.replace(/\.$/u, "") }) : failed
    : slow ? t("slow")
      : open && live && live.ships.length === 0 && !busy && talk.length > 0 && question === null && crew.list.length > 0 ? t("retry") : null;
  const aboard = new Set((plan?.ships ?? []).map(crewIdOf));
  const free = crew.list.filter(({ id }) => !aboard.has(id));
  const talkingTo = !older && pane?.kind === "ship" && paneShip && !setAside && paneShip.commodoreId ? paneShip.commodoreId : undefined;
  const steps = pane?.kind === "log" && plan ? [
    ...talk.flatMap((line) => line.status === "thinking" ? [] : [{ at: line.at, line, move: null }]),
    ...plan.moves.map((move) => ({ at: move.at, line: null, move })),
  ].sort((a, b) => a.at - b.at) : [];
  let order = 0;

  const goalButton = (ship: AdmiralPlanShip): ReactNode => (
    <button
      key={ship.id}
      type="button"
      className="admiral-deck-goal"
      data-on={paneShip?.id === ship.id || undefined}
      data-open={ship.goalOpen || undefined}
      onClick={() => show({ kind: "ship", shipId: ship.id })}
    >
      {ship.goalOpen ? t("goalOpen") : ship.goal}
    </button>
  );
  const pickCrew = (id: string, note: string, onPick: () => void): ReactNode => {
    const member = crew.of(id);
    return (
      <li key={id}>
        <button type="button" data-testid={`admiral-deck-pick-${id}`} onClick={onPick}>
          <CrewFace crew={member} size={32} />
          <span><b>{member.name}</b><i>{note || (member.kind === "taskforce" ? t("taskforce") : "")}</i></span>
        </button>
      </li>
    );
  };

  return (
    <section
      ref={rootRef}
      className="admiral-deck"
      role="region"
      aria-label={plan?.name ? t("deckNamedAria", { name: plan.name }) : t("deckAria")}
      data-testid="admiral-deck"
      data-admiral-tone={tone}
      data-settled={settled || undefined}
      data-folding={!open || undefined}
      data-short={area.height < ADMIRAL_DECK_SHORT || undefined}
      data-sail={sailing ? launching?.step : undefined}
      data-side={spot.side}
      data-calm={calm || undefined}
      style={{
        left: place.x + (dragged?.dx ?? 0),
        top: place.y + (dragged?.dy ?? 0),
        width: place.width,
        "--admiral-deck-dir": spot.side === "right" ? -1 : 1,
        "--admiral-deck-bridge": `${ADMIRAL_DECK_BRIDGE}px`,
        "--admiral-deck-room": `${Math.max(0, area.height - spot.y - 8)}px`,
      } as CSSProperties}
      data-dragging={dragged ? "" : undefined}
      onKeyDown={onKeyDown}
      onCompositionEnd={(event) => { composedAt.current = event.timeStamp; }}
    >
      {/* 말은 자르지 않고 모두 보인다. 사람이 새로 말하면 앞의 이야기는 일지로 간다. */}
      <div
        ref={talkRef}
        className="admiral-deck-talk"
        aria-live="polite"
        aria-label={t("talkAria")}
        style={{ maxHeight: maxTalk, bottom: `calc(100% + ${talkLift}px)` }}
      >
        {sailing ? null : lines.map((line, index) => (
          <div
            key={line.id}
            className="admiral-deck-line"
            data-admiral-deck-hit=""
            data-by={line.by}
            data-failed={line.failed || undefined}
            data-last={index === lines.length - 1 || undefined}
            style={{ "--at": centers[line.to ?? (line.by === "commodore" ? line.crewId ?? "" : line.by)] ?? 0.5, "--tone": toneVar(line) } as CSSProperties}
          >
            {line.by === "person" ? null : <b>{line.by === "admiral" ? t("admiral") : crewName(line.crewId)}</b>}
            <p>{line.failed ? t("silent") : line.text}</p>
          </div>
        ))}
      </div>

      <div ref={hullRef} className="admiral-deck-hull" data-admiral-deck-hit="" style={{ height: launching?.step === "go" ? 3 : settled ? height : from?.height ?? height }}>
        {launching?.step === "go" ? null : (
          <AdmiralComposerRing
            hostRef={hullRef}
            mode="plan"
            light={tone === "light"}
            working={busy && !calm}
            ready={ready}
            userTurn={question !== null}
            progress={ready ? 1 : plan ? Math.min(0.8, 0.22 + plan.moves.length * 0.12 + plan.ships.length * 0.04) : 0.1}
            ringRef={ringRef}
          />
        )}
      </div>
      {sailing ? <p className="admiral-deck-cry" role="status"><span>{plan?.name}</span><b>{t("launched")}</b></p> : null}

      <button
        ref={starRef}
        type="button"
        className="admiral-deck-star"
        data-admiral-deck-hit=""
        data-testid="admiral-deck-star"
        data-talking={talker === "admiral" || undefined}
        aria-label={t("fold")}
        style={{ left: spot.star.x - spot.x - starSize / 2, width: starSize, height: starSize, marginBottom: -Math.round(starSize * 0.26), "--lean": `${lean("admiral")}deg` } as CSSProperties}
        onPointerDown={onStarDown}
        onPointerMove={onStarMove}
        onPointerUp={onStarUp}
        onPointerCancel={() => { starDrag.current = null; setDragged(null); }}
        onClick={press(() => onTalk({ type: "press" }))}
      >
        <span><AdmiralAvatar state={admiralThinks ? "working" : "idle"} size={starSize} decorative /></span>
        {admiralThinks ? <Dots /> : null}
      </button>
      <div className="admiral-deck-ways" data-admiral-deck-hit={waysOpen ? "" : undefined}>
        {(() => {
          const waysWidth = admiralWaysWidth(1 + (onOpenFlow ? 1 : 0) + (onOpenConsole ? 1 : 0));
          return (
            <AdmiralWaysBox
              open={waysOpen}
              placement={{ side: "below", x: Math.max(0, Math.min(spot.width - waysWidth, spot.star.x - spot.x - waysWidth / 2)), y: 0 }}
              area={{ width: spot.width, height: ADMIRAL_WAYS_SIZE.height }}
              chatOpen={false}
              t={companionT}
              boxRef={waysBox}
              onChat={chooseWay(() => onTalk({ type: "toggle-chat" }))}
              onFlow={onOpenFlow ? chooseWay(() => { onTalk({ type: "console" }); onOpenFlow(); }) : undefined}
              onConsole={onOpenConsole ? chooseWay(() => { onTalk({ type: "console" }); onOpenConsole(); }) : undefined}
              onLeave={() => { ways.current?.close(true); starRef.current?.focus({ preventScroll: true }); }}
            />
          );
        })()}
      </div>

      <div ref={bodyRef} className="admiral-deck-body" inert={sailing || !open}>
        <div ref={rowRef} className="admiral-deck-row" data-hint={hint ? "" : undefined} data-tight={tight || undefined}>
          {waves.map(({ wave, columns }) => {
            const small = crowded && wave !== front?.wave;
            return (
              <div
                key={wave}
                className="admiral-deck-wave"
                data-deck-wave={wave}
                data-small={small || undefined}
                data-aim={drag && "wave" in drag.to && drag.to.wave === wave || undefined}
                style={small ? { flex: `0 0 ${stack}px` } : { flexGrow: columns.length }}
              >
                <div className="admiral-deck-stand">
                  {columns.map((column) => {
                    const member = crew.of(column.crewId);
                    const moving = drag?.key === column.key;
                    const thinks = thinking.has(column.crewId) && !column.again;
                    const moved = hint !== null && !plan?.ships.some((ship) => ship.id === column.ships[0]?.id && ship.wave === column.wave);
                    const words = { name: member.name, goals: goalsOf(column.ships), wave: column.wave };
                    return (
                      <div
                        key={column.key}
                        className="admiral-deck-column"
                        data-deck-column={column.key}
                        data-deck-crew={column.again ? "" : column.crewId}
                        data-again={column.again || undefined}
                        data-moved={moved || undefined}
                        data-drag={moving || undefined}
                        data-talking={talker === column.crewId && !column.again || undefined}
                        data-first={column.wave === 1 || undefined}
                        style={{
                          "--i": order++,
                          "--lean": `${lean(column.crewId)}deg`,
                          ...(small ? { width: Math.min(30, (stack - 34) / Math.max(1, columns.length - 1)) } : {}),
                          ...(moving ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : {}),
                        } as CSSProperties}
                      >
                        <button
                          type="button"
                          className="admiral-deck-face"
                          data-testid={`admiral-deck-crew-${column.crewId}`}
                          tabIndex={small ? -1 : 0}
                          aria-label={t(column.again ? "crewAgainAria" : "crewAria", words)}
                          {...(small ? {} : gripProps(column))}
                          onClick={press(() => { if (small) setSpread(wave); else if (column.ships[0]) show({ kind: "ship", shipId: column.ships[0].id }); })}
                        >
                          <span className="admiral-deck-pit"><span className="admiral-deck-hop" data-admiral-deck-hit=""><CrewFace crew={member} size={small ? 32 : FACE_PX} thinking={thinks} /></span></span>
                          {thinks ? <Dots /> : null}
                          {small || tight ? null : <b>{member.name}</b>}
                        </button>
                        {small || tight ? null : column.ships.map(goalButton)}
                      </div>
                    );
                  })}
                </div>
                {small ? (
                  <button type="button" className="admiral-deck-mark" aria-label={t("waveOpenAria", { n: wave, crew: columns.length, count: taskCount(columns) })} onClick={() => setSpread(wave)}>
                    <b>{t("wave", { n: wave })}</b> {t("waveCount", { count: taskCount(columns) })}
                  </button>
                ) : <p className="admiral-deck-mark"><b>{t("wave", { n: wave })}</b> {waveNote(wave)}</p>}
              </div>
            );
          })}
          {held.length > 0 ? (
            <div className="admiral-deck-wave is-held" data-deck-wave="0">
              <div className="admiral-deck-stand">
                {held.map((ship) => (
                  <div key={ship.id} className="admiral-deck-column" data-deck-column={`held-${ship.id}`} data-deck-crew={aboard.has(crewIdOf(ship)) ? "" : crewIdOf(ship)}>
                    <button type="button" className="admiral-deck-face" aria-label={t("heldAria", { name: crewName(crewIdOf(ship)), goal: ship.goal })} onClick={() => show({ kind: "ship", shipId: ship.id })}>
                      <span className="admiral-deck-pit"><span className="admiral-deck-hop" data-admiral-deck-hit=""><CrewFace crew={crew.of(crewIdOf(ship))} size={34} resting /></span></span>
                      <b>{crewName(crewIdOf(ship))}</b>
                    </button>
                  </div>
                ))}
              </div>
              <p className="admiral-deck-mark"><b>{t("held")}</b></p>
            </div>
          ) : null}
          {plan ? (
            <button
              type="button"
              className="admiral-deck-plus"
              data-testid="admiral-deck-call"
              aria-label={t("call")}
              title={t("call")}
              aria-expanded={pane?.kind === "call"}
              data-aim={drag && "wave" in drag.to && drag.to.wave > waves.length || undefined}
              onClick={() => show({ kind: "call" })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </button>
          ) : null}
          {gone.map((item) => (
            <div key={item.key} className="admiral-deck-column is-gone" aria-hidden="true" style={{ left: item.x, width: item.w }}>
              <span className="admiral-deck-pit"><span className="admiral-deck-hop"><CrewFace crew={crew.of(item.crewId)} /></span></span>
            </div>
          ))}
        </div>
        {tight && front ? (
          <ul className="admiral-deck-roll">
            {front.columns.map((column) => <li key={column.key}><b>{crewName(column.crewId)}</b>{column.ships.map(goalButton)}</li>)}
          </ul>
        ) : null}
        {drag ? (
          <p className="admiral-deck-drop" role="status">
            {"hold" in drag.to ? t("dropHold") : t(drag.to.wave > waves.length ? "dropNew" : "dropWave", { n: drag.to.wave })}
          </p>
        ) : null}

        {/* 정할 것이 나오는 자리. 늘 여기 하나다. */}
        {pane ? (
          <div
            key={"shipId" in pane ? `${pane.kind}-${pane.shipId}` : pane.kind}
            ref={paneRef}
            className="admiral-deck-pane"
            data-testid={`admiral-deck-pane-${pane.kind}`}
            tabIndex={-1}
            style={{ maxHeight: Math.max(110, area.height - spot.y - 204) }}
          >
            <button type="button" className="admiral-deck-shut" aria-label={t("close")} onClick={() => { setPane(null); focusAdmiralComposer(); }}>
              <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            </button>
            {pane.kind === "call" ? (
              <>
                <h3>{t("callTitle")}</h3>
                {crew.list.length === 0 ? (
                  <>
                    <p>{t("callNone")}</p>
                    <div className="admiral-deck-acts"><button type="button" onClick={requestCommodoreCreate}>{t("create")}</button></div>
                  </>
                ) : free.length === 0 ? <p>{t("callAll")}</p> : (
                  <ul className="admiral-deck-crew">
                    {free.map(({ id, role }) => {
                      const aside = plan?.aside.find((ship) => crewIdOf(ship) === id);
                      return pickCrew(
                        id,
                        aside ? t(aside.how === "drop" ? "callDropped" : "callHeld", { goal: aside.goal }) : role,
                        () => {
                          if (aside) edit({ op: "recall", shipId: aside.id });
                          else if (!older) edit({ op: "add", ...targetOf(id) });
                          else {
                            setPane(null);
                            void sendAdmiralMessage(t("callAsk", { name: crewName(id) }), language, { plan: true });
                          }
                        },
                      );
                    })}
                  </ul>
                )}
              </>
            ) : null}
            {pane.kind === "ship" && paneShip ? (
              <>
                <h3>
                  {paneShip.goalOpen ? t("goalOpen") : paneShip.goal}
                  <small>{crewName(crewIdOf(paneShip))}, {setAside ? t(paneShip.how === "drop" ? "asideDropped" : "asideHeld") : t("wave", { n: paneShip.wave })}</small>
                </h3>
                {setAside ? (
                  <div className="admiral-deck-acts"><button type="button" onClick={() => edit({ op: "recall", shipId: paneShip.id })}>{t("recall")}</button></div>
                ) : (
                  <div className="admiral-deck-acts">
                    <button type="button" disabled={crew.list.length < 2} onClick={() => show({ kind: "swap", shipId: paneShip.id })}>{t("swap")}</button>
                    <button type="button" disabled={paneShip.wave <= 1} onClick={() => edit({ op: "wave", shipId: paneShip.id, wave: paneShip.wave - 1 })}>{t("sooner")}</button>
                    <button
                      type="button"
                      disabled={paneShip.wave >= waves.length && plan?.ships.filter((ship) => ship.wave === paneShip.wave).length === 1}
                      onClick={() => edit({ op: "wave", shipId: paneShip.id, wave: paneShip.wave + 1 })}
                    >
                      {t("later")}
                    </button>
                    <button type="button" disabled={(plan?.ships.length ?? 0) < 2} onClick={() => edit({ op: "hold", shipId: paneShip.id })}>{t("hold")}</button>
                    <button type="button" disabled={(plan?.ships.length ?? 0) < 2} onClick={() => edit({ op: "drop", shipId: paneShip.id })}>{t("drop")}</button>
                  </div>
                )}
                <dl>
                  <div><dt>{t("why")}</dt><dd>{paneShip.why}</dd></div>
                  {paneShip.items.length ? <div><dt>{t("items")}</dt><dd>{paneShip.items.map((item, index) => <span key={index}>{item}</span>)}</dd></div> : null}
                  {paneShip.personWords ? <div><dt>{t("words")}</dt><dd>{paneShip.personWords}</dd></div> : null}
                  {paneShip.constraints ? <div><dt>{t("rules")}</dt><dd>{paneShip.constraints}</dd></div> : null}
                  {paneShip.fallback ? <div><dt>{t("fallback")}</dt><dd>{paneShip.fallback}</dd></div> : null}
                </dl>
              </>
            ) : null}
            {pane.kind === "swap" && paneShip ? (
              <>
                <h3>{t("swapTitle", { goal: paneShip.goal })}</h3>
                <ul className="admiral-deck-crew">
                  {crew.list.filter(({ id }) => id !== crewIdOf(paneShip)).map(({ id, role }) => pickCrew(id, role, () => edit({ op: "assign", shipId: paneShip.id, ...targetOf(id) })))}
                </ul>
              </>
            ) : null}
            {pane.kind === "log" ? (
              <>
                <h3>{t("logTitle")}</h3>
                {plan?.aside.some((ship) => ship.how === "drop") ? (
                  <ul className="admiral-deck-aside">
                    {plan.aside.filter((ship) => ship.how === "drop").map((ship) => (
                      <li key={ship.id}><span>{crewName(crewIdOf(ship))}, {ship.goal}</span><button type="button" onClick={() => edit({ op: "recall", shipId: ship.id })}>{t("recall")}</button></li>
                    ))}
                  </ul>
                ) : null}
                {steps.length === 0 ? <p>{t("logEmpty")}</p> : (
                  <ol className="admiral-deck-log">
                    {steps.map(({ line, move }) => move ? (
                      <li key={move.id} data-move="">
                        <span>{move.text}{move.by === "admiral" ? ` (${t("byAdmiral")})` : ""}</span>
                        <button type="button" onClick={() => { setPane(null); if (plan) void undoAdmiralPlan(plan.id, move.id); focusAdmiralComposer(); }}>{t("undo")}</button>
                      </li>
                    ) : (
                      <li key={line.id}>
                        <b>{line.by === "person" ? t("person") : line.by === "admiral" ? t("admiral") : crewName(line.commodoreId)}</b>
                        <span>{line.status === "failed" ? t("silent") : line.text}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            ) : null}
            {pane.kind === "cancel" ? (
              <>
                <h3>{t("cancelTitle")}</h3>
                <p>{t("cancelNote")}</p>
                <div className="admiral-deck-acts">
                  <button type="button" onClick={() => { setPane(null); focusAdmiralComposer(); }}>{t("keep")}</button>
                  <button
                    type="button"
                    className="is-stop"
                    data-testid="admiral-deck-cancel-confirm"
                    onClick={() => { if (plan) void closeAdmiralPlan(plan.id).then((closed) => { if (closed) onTalk({ type: "planning", on: false }); }); }}
                  >
                    {t("cancel")}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        ) : question !== null && plan?.proposal ? (
          <div key={plan.proposal.id} className="admiral-deck-ask" role="group" aria-label={question || t("ask")}>
            <h3>{question || t("ask")}</h3>
            <div className="admiral-deck-answers" aria-label={t("answersAria")} onKeyDown={onAnswerKey}>
              {options.map((option, index) => (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`admiral-deck-option-${option.id}`}
                  onPointerEnter={(event) => { if (event.pointerType !== "touch") setHint(option.ships ?? null); }}
                  onPointerLeave={() => setHint(null)}
                  onFocus={(event) => { if (event.target.matches(":focus-visible")) setHint(option.ships ?? null); }}
                  onBlur={() => setHint(null)}
                  onClick={() => { if (!calm) ringRef.current?.pulseSend(); edit({ op: "option", proposalId: plan.proposal!.id, optionId: option.id }); }}
                >
                  <b>{option.label}</b>
                  {option.detail ? <span>{index === 0 ? t("recommended") : ""}{option.detail}</span> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {alert ? (
          <div className="admiral-deck-alert" role={snap.planError || failed ? "alert" : "status"}>
            <span>{alert}</span>
            {failure && !snap.planError ? (
              <>
                {needsAdmiralSignIn(failure.entry.error, failure.entry.detail) ? (
                  <button type="button" data-testid="admiral-deck-sign-in" onClick={() => {
                    window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section: "providers" } }));
                    // 로그인하는 화면을 가리지 않는다.
                    onTalk({ type: "close" });
                  }}>{t("signIn")}</button>
                ) : null}
                {retrying ? null : <button type="button" data-testid="admiral-deck-again" onClick={() => void sendAdmiralMessage(failure.said, language, { plan: true })}>{t("again")}</button>}
              </>
            ) : null}
          </div>
        ) : null}
        <AdmiralComposerNotices language={language} />
        <div className="admiral-deck-helm">
          <div className="fc-composer-capsule objectives-commodore-composer admiral-composer-with-modes">
            <div className="admiral-composer-input-row">
              <AdmiralComposerRow
                composer={composer}
                language={language}
                placeholder={talkingTo ? t("sayTo", { name: crewName(talkingTo) }) : t(question === null ? "say" : "answer")}
                plan
                planTo={talkingTo}
                onType={() => { if (!calm) ringRef.current?.pulseKey(); }}
                onSend={() => { if (!calm) ringRef.current?.pulseSend(); setPane(null); }}
                onSent={undefined}
              />
            </div>
          </div>
          <DeckSail
            t={t}
            calm={calm}
            ready={ready}
            waiting={goalOpen}
            disabled={!plan || plan.ships.length === 0 || goalOpen || launching !== null}
            onHeat={(heat) => ringRef.current?.setHeat(heat)}
            onSail={() => void sail()}
          />
        </div>
        <footer>
          <b>{plan?.name}</b>
          <span title={plan?.aim}>{plan ? [plan.aim, plan.due && !plan.aim.includes(plan.due) ? plan.due : ""].filter(Boolean).join(", ") : ""}</span>
          {plan ? (
            <>
              <button type="button" data-testid="admiral-deck-log" aria-expanded={pane?.kind === "log"} onClick={() => show({ kind: "log" })}>{t("log")}{plan.moves.length ? ` ${plan.moves.length}` : ""}</button>
              <button type="button" data-testid="admiral-deck-cancel" aria-expanded={pane?.kind === "cancel"} onClick={() => show({ kind: "cancel" })}>{t("cancel")}</button>
            </>
          ) : null}
          <button type="button" data-testid="admiral-deck-fold" onClick={() => onTalk({ type: "close" })}>{t("fold")}</button>
        </footer>
      </div>
    </section>
  );
}
