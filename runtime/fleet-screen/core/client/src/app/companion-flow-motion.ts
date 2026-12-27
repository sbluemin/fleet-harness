/**
 * 제독이 대화를 거두고 플로우를 펼치는 움직임. 말풍선과 카드는 복사본이 날고, 진짜는 모두 놓일 때까지 자리만 지킨다.
 * 하나씩 바꿔 끼우면 그때마다 창의 층이 새로 나뉘어 큰 창에서 한 장씩 빈다. 끝에 한 번만, 진짜가 화면에 오른 뒤에 복사본을 걷는다.
 * 모든 움직임이 한 시간축에 있어, 도중에 다시 누르면 방향만 뒤집어 지금 보이는 곳에서 되돌아간다.
 */
import { findChatAdmiral, flyChatSeat, type ChatSeat } from "./companion-chat-hop.js";
import { pictureOf } from "./companion-partner-header.js";

export type FlowScene = "chat" | "flow";

const GATHER_MS = 380;
const DEAL_MS = 460;
/** 제독이 자리를 떠난 뒤에 거두기 시작한다. */
const GATHER_AT_MS = 90;
const DEAL_AT_MS = 360;
/** 창이 플로우로 열리면 뛰어드는 제독이 떠나고 이만큼 뒤에, 내려앉기 직전부터 펼친다. */
const OPENING_DEAL_MS = 200;
/** 제독이 끝내 떠나지 못해도 카드는 나온다. 창을 여는 이동의 한도와 같다. */
const OPENING_LEAVE_LIMIT_MS = 2_000;
/** 하나씩 늦추는 간격과, 많을 때 모두 합한 한도. */
const PACE_MS = 30;
const SPREAD_MS = 230;
/** 다 내놓은 제독이 대화로 돌아가는 때. */
const SEAT_BACK_AT_MS = 440;
const SEAT_BACK_MS = 440;
const SEAT_DOWN_MS = 400;
/** 도중에 되돌릴 때 이보다 빨리 날지 않는다. */
const SEAT_TURN_MIN_MS = 220;
const PUFF_MS = 620;
const FADE_MS = 260;
const TUCK_MS = 200;
const GATHERED_SCALE = 0.04;
/** 진짜 화면이 올라갔다는 신호가 끝내 없어도 이때는 복사본을 걷는다. 평소에는 닿지 않는다. */
const REVEAL_LIMIT_MS = 1_000;
/** 이보다 많으면 멀리 있는 것은 함께 흐려진다. */
const MOST_PIECES = 24;

const CHAT_PIECES = [
  ".group-chat-column > *:not([data-virtual-spacer], .agent-chat-sr-only, .group-chat-empty-surface)",
  ".admiral-thought-wrap", ".admiral-welcome-title", ".admiral-welcome-body", ".admiral-welcome-create",
  ".group-chat-dock", ".companion-goal", ".companion-notice-cards", ".context-rail-stack",
  ".companion-partner > .avatar-context-trigger", ".companion-partner-side.is-wait",
  // 제독은 스스로 옮겨 간다. 다른 상대의 얼굴만 함께 거둔다.
  ".companion-partner-avatar:not(:has(.admiral-avatar))", ".companion-partner-side.is-back:not(:has(.admiral-avatar))", ".companion-partner-flow",
].join(", ");
const FLOW_PIECES = [
  "[data-command-board-card]", ".command-board-col-empty", ".command-board-col-quick-add", ".command-board-col-head",
  ".command-board-lane-head", ".command-board-empty-card", ".command-board-empty-strip",
  ".command-board-done-more .commodore-objective-panel-section-head",
].join(", ");
/** 좁은 창에서 카드를 모두 덮는 상세. */
const FLOW_DETAIL = ".command-board-dock-panel";
/** 제자리에서 나타나는 플로우의 테두리. */
const FLOW_FRAME = ".command-board-shell-bar, .command-board-narrow-cols, .command-board-active-filters, .command-board-dock, .command-board-swim-sticky";
const AVATAR = ".mongle-avatar, .admiral-avatar";

interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
interface Piece {
  readonly element: HTMLElement;
  readonly box: Box;
  readonly clip: string;
  /** 머리 아래로 흐려져 들어간 말이다. 날리면 제독과 이름표를 덮으므로 제자리에서 사라지고 나타난다. */
  readonly tucked: boolean;
  /** 상대의 이름표나 얼굴이다. 말풍선보다 위에 선다. */
  readonly head: boolean;
}

export interface FlowMotionParts {
  /** 창의 껍데기. */
  readonly shell: HTMLElement;
  readonly chat: HTMLElement;
  readonly flow: HTMLElement;
  /** 왼쪽 아래의 제독. */
  readonly admiral: HTMLElement;
  /** 복사본이 나는 투명한 층. */
  readonly air: HTMLElement;
}

export interface FlowMotion {
  /** 창이 열리며 펼치기만 한다. 거둔 것이 없어 되감을 곳도 없다. */
  readonly fresh: boolean;
  /** 방향을 뒤집는다. */
  turn(): void;
  stop(): void;
}

export function flowMotionReduced(doc: Document): boolean {
  return doc.documentElement.dataset.reduceMotion === "on"
    || doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** 대화 위에 뜬 상대의 머리가 덮는 높이. 그 위로 지나간 말은 점점 흐려진다. */
function headOf(element: Element): number {
  if (!element.parentElement?.matches(".group-chat-column")) return 0;
  const column = element.closest(".companion-admiral.has-partner");
  return column ? Number.parseFloat(getComputedStyle(column).getPropertyValue("--conversation-overlay-top")) || 0 : 0;
}

/** 스크롤 밖으로 잘린 만큼을 뺀, 눈에 보이는 조각만 고른다. */
function visiblePieces(root: HTMLElement, selector: string, air: HTMLElement): Piece[] {
  const origin = air.getBoundingClientRect();
  const card = air.closest(".companion-chat-shell")?.getBoundingClientRect() ?? origin;
  const pieces: Piece[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    if (element.parentElement?.closest(selector)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || getComputedStyle(element).visibility === "hidden") continue;
    let { top, right, bottom, left } = rect;
    for (let parent = element.parentElement; parent && parent !== root.parentElement; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (overflowX === "visible" && overflowY === "visible") continue;
      const frame = parent.getBoundingClientRect();
      top = Math.max(top, frame.top);
      right = Math.min(right, frame.right);
      bottom = Math.min(bottom, frame.bottom);
      left = Math.max(left, frame.left);
    }
    top = Math.max(top, card.top);
    right = Math.min(right, card.right);
    bottom = Math.min(bottom, card.bottom);
    left = Math.max(left, card.left);
    if (bottom - top <= Math.min(20, rect.height * 0.5) || right - left <= Math.min(40, rect.width * 0.5)) continue;
    const under = headOf(element) - (rect.top - card.top);
    const cut = [top - rect.top, rect.right - right, rect.bottom - bottom, left - rect.left];
    pieces.push({
      element,
      box: { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height },
      clip: cut.some((value) => value > 1) ? `inset(${cut.map((value) => `${Math.max(0, value)}px`).join(" ")})` : "",
      tucked: under > 1,
      head: element.closest(".companion-partner-slot") !== null,
    });
  }
  return pieces;
}

function piecesOf(scene: FlowScene, root: HTMLElement, air: HTMLElement): Piece[] {
  if (scene === "chat") return visiblePieces(root, CHAT_PIECES, air);
  const [detail] = visiblePieces(root, FLOW_DETAIL, air);
  return detail && detail.box.width > air.clientWidth * 0.8 ? [detail] : visiblePieces(root, FLOW_PIECES, air);
}

/** 캔버스와 입력칸은 복제해도 속이 비므로 그려진 모습을 옮긴다. */
function copyLooks(source: HTMLElement, copy: HTMLElement): void {
  const faces = source.matches(AVATAR) ? [source] : [...source.querySelectorAll<HTMLElement>(AVATAR)];
  const copies = copy.matches(AVATAR) ? [copy] : [...copy.querySelectorAll<HTMLElement>(AVATAR)];
  faces.forEach((face, index) => {
    const picture = pictureOf(face, face.ownerDocument);
    if (!picture) return;
    picture.style.cssText = "display: block; width: 100%; height: 100%;";
    copies[index]?.replaceChildren(picture);
  });
  const fields = source.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((field, index) => { field.value = fields[index]?.value ?? ""; });
}

/** 모습은 조상의 선택자에도 걸려 있다. 자리를 차지하지 않는 빈 조상으로 감싸 같은 규칙을 받게 한다. */
function ghostOf({ element, box, clip, tucked }: Piece, root: HTMLElement): { readonly outer: HTMLElement; readonly inner: HTMLElement } {
  const doc = element.ownerDocument;
  const copy = element.cloneNode(true) as HTMLElement;
  copyLooks(element, copy);
  copy.style.cssText += `;position: relative; inset: auto; margin: 0; box-sizing: border-box; width: ${box.width}px; height: ${box.height}px; max-width: none; max-height: none; transform: none; opacity: 1; clip-path: ${clip || "none"};`;
  let top: HTMLElement = copy;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const husk = parent.cloneNode(false) as HTMLElement;
    husk.dataset.husk = "";
    const { containerType, width, height, boxSizing, paddingLeft, paddingRight } = getComputedStyle(parent);
    if (containerType === "normal") husk.style.setProperty("display", "contents", "important");
    else {
      // 폭에 따라 바뀌는 규칙이 이 조상의 크기를 잰다. 같은 폭의 빈 상자로 남긴다.
      const inset = boxSizing === "border-box" ? Number.parseFloat(paddingLeft) + Number.parseFloat(paddingRight) + parent.offsetWidth - parent.clientWidth : 0;
      const size = { width: `${Number.parseFloat(width) - inset}px`, ...(containerType === "size" ? { height } : {}) };
      const plain = { display: "block", position: "static", "box-sizing": "content-box", "min-width": "0", "max-width": "none", margin: "0", padding: "0", border: "0", background: "none", "box-shadow": "none", overflow: "visible", opacity: "1", transform: "none" };
      for (const [name, value] of Object.entries({ ...plain, ...size })) husk.style.setProperty(name, value, "important");
    }
    husk.append(top);
    top = husk;
    if (parent === root) break;
  }
  for (const node of [top, ...top.querySelectorAll<HTMLElement>("*")]) {
    for (const name of ["id", "data-testid", "name", "inert", "aria-live"]) node.removeAttribute(name);
  }
  const outer = doc.createElement("div");
  const inner = doc.createElement("div");
  outer.className = "companion-flow-ghost";
  outer.style.cssText = `left: ${box.x}px; top: ${box.y}px; width: ${box.width}px; height: ${box.height}px;`;
  if (tucked) {
    // 머리의 그림자가 가리던 만큼 똑같이 흐려 둔다. 복사하는 순간 밝아지지 않게 한다.
    const head = headOf(element);
    inner.style.maskImage = `linear-gradient(to bottom, transparent ${-box.y}px, rgb(0 0 0 / 0.18) ${head / 2 - box.y}px, #000 ${head - box.y}px)`;
  }
  inner.append(top);
  outer.append(inner);
  return { outer, inner };
}

/** 복사본이 겹치는 순서. 거두는 말풍선이 맨 아래이고, 펼치는 것은 거두는 것보다 늘 위에 선다. */
const LAYER = { gatheredHead: "1", dealt: "2", dealtHead: "3", admiral: "4" } as const;

/**
 * 화면을 바꾼 직후, 아직 그려지기 전에 부른다. `gathered`는 바꾸기 전에 담아 둔 조각이다.
 * `fresh`면 닫혀 있던 창이 플로우로 열린 것이라 바로 펼치기만 한다. 테두리는 이미 보인다.
 */
export function startFlowMotion(parts: FlowMotionParts, first: FlowScene, gathered: FlowGathered, fresh: boolean, onEnd: (scene: FlowScene) => void): FlowMotion {
  const { shell, chat, flow, admiral, air } = parts;
  const view = air.ownerDocument.defaultView!;
  const dealAt = fresh ? 0 : DEAL_AT_MS;
  const total = dealAt + SPREAD_MS + DEAL_MS;
  const from: FlowScene = first === "flow" ? "chat" : "flow";
  const running = new Set<Animation>();
  let to = first;
  shell.dataset.flowMoving = "true";
  let dealt = false;
  let ended = false;
  let timer = 0;
  let revealing = 0;
  /** 드러낸 진짜 화면을 기다리는 차례. 그사이 방향이 바뀌면 무효가 된다. */
  let reveals = 0;
  /** 시간축은 끝났지만 제독이 아직 날고 있다. */
  let waiting = false;

  /** 시간축의 `at`에서 시작해 `duration` 동안 움직인다. 모두 같은 때에 끝나야 함께 되감긴다. */
  const play = (element: Element, frames: Keyframe[], at: number, duration: number, easing = "linear", fill: FillMode = "both"): void => {
    const animation = element.animate(frames, { delay: at, duration, endDelay: Math.max(0, total - at - duration), easing, fill });
    animation.currentTime = clock.currentTime;
    running.add(animation);
  };
  /** 진짜 화면의 조각은 모두 시간축의 끝에 함께 풀려난다. 먼저 끝나는 것이 있으면 그때마다 층이 새로 나뉜다. */
  const appear = (element: Element, at: number): void => play(element, [{ opacity: 0, easing: "ease-out" }, { opacity: 1, offset: FADE_MS / (total - at) }, { opacity: 1 }], at, total - at, "linear", "backwards");

  const clock = air.animate([{ opacity: 1 }, { opacity: 1 }], { duration: total });
  running.add(clock);

  const origin = air.getBoundingClientRect();
  // 크게 펼친 창이 줄어드는 동안에도 제독이 선 왼쪽 아래를 기준으로 난다.
  air.style.cssText = `inset: auto auto 0 0; width: ${origin.width}px; height: ${origin.height}px;`;
  const seat = admiral.getBoundingClientRect();
  const hand = { x: seat.left - origin.left + seat.width / 2, y: seat.top - origin.top + seat.height / 2 };
  const pace = (count: number): number => Math.min(PACE_MS, SPREAD_MS / Math.max(1, count));
  const toHand = ({ x, y, width, height }: Box): { readonly dx: number; readonly dy: number } => ({ dx: hand.x - x - width / 2, dy: hand.y - y - height / 2 });

  // 가까운 것부터 제독에게 들어간다.
  for (const { outer, tucked } of gathered.pieces) {
    if (!tucked) continue;
    air.append(outer);
    outer.style.opacity = "1";
    play(outer, [{ opacity: 1 }, { opacity: 0 }], 0, TUCK_MS, "ease-out");
  }
  const near = gathered.pieces.filter((piece) => !piece.tucked).sort((a, b) => b.box.y + b.box.height - a.box.y - a.box.height);
  near.forEach(({ outer, inner, box, head }, index) => {
    const { dx, dy } = toHand(box);
    const at = (from === "chat" ? GATHER_AT_MS : 0) + index * pace(near.length);
    air.append(outer);
    outer.style.opacity = "1";
    if (head) outer.style.zIndex = LAYER.gatheredHead;
    play(outer, [{ transform: "none" }, { transform: `translateX(${dx}px)` }], at, GATHER_MS, "cubic-bezier(.62, 0, .8, .55)");
    play(inner, [
      { transform: "none", opacity: 1 },
      { opacity: 1, offset: 0.78 },
      { transform: `translateY(${dy}px) scale(${GATHERED_SCALE})`, opacity: 0 },
    ], at, GATHER_MS, "cubic-bezier(.4, -.12, .7, .7)");
  });

  const target = first === "flow" ? flow : chat;
  /** 펼치기 전까지 새 화면은 자리만 잡는다. 되감기는 동안에는 돌아갈 화면을 가린다. */
  const curtain = (element: HTMLElement): Animation => element.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: "both" });
  let veil: Animation | null = fresh ? null : curtain(target);
  const lift = (): void => { veil?.cancel(); veil = null; };

  // 제독은 왼쪽 아래에서 거두고 펼친 뒤에야 대화로 돌아간다. 앉은 제독은 `data-flow-seat`이 가리키는 한 자리에만 보이고,
  // 나는 동안(`air`)에는 비행 아바타가 제독이다.
  const managed = !fresh && !shell.dataset.hopOpening && !shell.dataset.hopClosing;
  let beat = 0;
  let heading: ChatSeat = first === "flow" ? "chat" : "corner";
  let flying = false;
  let land: (() => void) | null = null;
  // 대화가 물러나면 거기 앉은 제독도 함께 사라진다. 비행 아바타가 그려질 때까지 그 모습을 세워 둔다.
  if (gathered.admiral) {
    air.append(gathered.admiral.outer);
    gathered.admiral.outer.style.cssText += `; opacity: 1; z-index: ${LAYER.admiral};`;
  }
  const sit = (seat: ChatSeat | "air"): void => {
    shell.dataset.flowSeat = seat;
    gathered.admiral?.outer.remove();
  };
  const seatNow = (): ChatSeat => {
    const at = Number(clock.currentTime ?? 0);
    if (first === "flow") return to === "flow" || at > SEAT_DOWN_MS ? "corner" : "chat";
    return to === "chat" && at >= SEAT_BACK_AT_MS ? "chat" : "corner";
  };
  /** 대화의 제독은 나는 복사본보다 아래에 있다. 다 끝날 때까지 맨 위의 비행 아바타가 자리를 지켜 말풍선에 덮이지 않게 한다. */
  const canSit = (seat: ChatSeat): boolean => seat === "corner";
  const settle = (): void => { if (land && canSit(heading)) land(); };
  const steer = (): void => {
    if (shell.dataset.hopLeaving || shell.dataset.hopClosing) return;
    const seat = seatNow();
    if (seat !== heading) {
      heading = seat;
      land = null;
      flying = true;
      const at = Number(clock.currentTime ?? 0);
      const durationMs = first === "flow" && to === "chat" ? Math.max(SEAT_TURN_MIN_MS, Math.min(SEAT_DOWN_MS, at)) : seat === "chat" ? SEAT_BACK_MS : SEAT_DOWN_MS;
      const took = flyChatSeat(shell, {
        to: seat,
        durationMs,
        onLeft: () => { if (!ended) sit("air"); },
        onLanded: (release) => {
          if (ended || heading !== seat) return;
          land = () => {
            land = null;
            flying = false;
            sit(seat);
            release();
          };
          if (waiting) finish();
          else settle();
        },
      });
      if (!took) {
        flying = false;
        if (canSit(seat)) sit(seat);
        else land = () => { land = null; sit(seat); };
      }
    }
    settle();
  };
  const keepSteering = (): void => {
    steer();
    beat = view.requestAnimationFrame(keepSteering);
  };
  if (managed) {
    // 플로우로 갈 때는 세워 둔 모습이 제독이다. 왼쪽 아래의 제독은 도착할 때까지 숨는다.
    shell.dataset.flowSeat = first === "chat" ? "corner" : "air";
    keepSteering();
  } else if (!fresh) flyChatSeat(shell, { to: first === "flow" ? "corner" : "chat", durationMs: SEAT_DOWN_MS, onLeft: () => undefined, onLanded: () => undefined });
  const body = admiral.firstElementChild;
  // 열리는 창의 제독은 아직 뛰어드는 중이다.
  if (body && !fresh) {
    play(body, [
      { transform: "none" },
      { transform: "scale(1.12, .9)", offset: 0.2 },
      { transform: "scale(1.14, .94)", offset: 0.45 },
      { transform: "scale(.93, 1.08)", offset: 0.68 },
      { transform: "scale(1.03, .98)", offset: 0.86 },
      { transform: "none" },
    ], first === "chat" ? 0 : dealAt, PUFF_MS, "ease-in-out");
  }

  const deal = (): void => {
    dealt = true;
    lift();
    if (first === "flow" && !fresh) for (const element of flow.querySelectorAll(FLOW_FRAME)) appear(element, dealAt);
    // 얼굴까지 다 그려진 지금 복사한다. 위에서부터 놓인다.
    const pieces = piecesOf(first, target, air).filter((piece) => !piece.tucked).sort((a, b) => a.box.y - b.box.y).slice(0, MOST_PIECES);
    // 가장자리에 걸쳐 날지 않는 것은 나머지가 놓일 즈음 제자리에서 나타난다.
    const flying = new Set(pieces.map(({ element }) => element));
    const frame = shell.getBoundingClientRect();
    for (const element of target.querySelectorAll<HTMLElement>(first === "flow" ? FLOW_PIECES : CHAT_PIECES)) {
      if (flying.has(element) || pieces.some((piece) => piece.element.contains(element))) continue;
      const { top, right, bottom, left } = element.getBoundingClientRect();
      if (right <= frame.left || left >= frame.right || bottom <= frame.top || top >= frame.bottom) continue;
      appear(element, dealAt + FADE_MS);
    }
    const ghosts = pieces.map((piece) => ghostOf(piece, target));
    pieces.forEach(({ element, box, head }, index) => {
      const { outer, inner } = ghosts[index]!;
      const { dx, dy } = toHand(box);
      const at = dealAt + index * pace(pieces.length);
      air.append(outer);
      outer.style.opacity = "1";
      outer.style.zIndex = head ? LAYER.dealtHead : LAYER.dealt;
      play(element, [{ opacity: 0 }, { opacity: 0 }], 0, total, "linear", "backwards");
      play(outer, [{ transform: `translateX(${dx}px)` }, { transform: "none" }], at, DEAL_MS, "cubic-bezier(.12, .75, .3, 1)");
      play(inner, [
        { transform: `translateY(${dy}px) scale(${GATHERED_SCALE})`, opacity: 0 },
        { opacity: 1, offset: 0.16 },
        { transform: "none", opacity: 1 },
      ], at, DEAL_MS, "cubic-bezier(.3, .7, .25, 1)");
    });
  };

  const stop = (): void => {
    if (ended) return;
    ended = true;
    view.clearTimeout(timer);
    view.cancelAnimationFrame(beat);
    view.cancelAnimationFrame(revealing);
    delete shell.dataset.flowSeat;
    delete shell.dataset.flowMoving;
    air.ownerDocument.removeEventListener("visibilitychange", finish);
    leaving.disconnect();
    lift();
    for (const animation of running) animation.cancel();
    running.clear();
    air.replaceChildren();
    air.style.cssText = "";
  };
  function finish(): void {
    if (ended) return;
    const leaving = shell.dataset.hopClosing !== undefined;
    if (flying && !land && !leaving && !air.ownerDocument.hidden) {
      waiting = true;
      return;
    }
    const landed = to;
    const alight = leaving ? null : land;
    stop();
    // 막을 걷어 진짜 제독이 드러난 바로 그 장부터 비행 아바타를 내린다.
    alight?.();
    delete shell.dataset.flowSeat;
    onEnd(landed);
  }
  /**
   * 시간축이 끝나 진짜 화면이 복사본 아래에 드러났다. 그것이 화면에 오른 뒤에 복사본을 걷는다.
   * 합성기의 애니메이션은 같은 때에 바뀐 층이 활성화된 뒤에야 시작하므로, `ready`가 그 신호다.
   * 합성기가 맡지 않으면 다음 장에 바로 풀린다. 그래서 `will-change: opacity`로 제 층을 가진 플로우에서 뜻이 있다.
   */
  const reveal = (): void => {
    if (ended) return;
    const turn = ++reveals;
    lift();
    const seen = (to === "flow" ? flow : chat).animate([{ opacity: 0.999 }, { opacity: 1 }], { duration: 60 });
    const clear = (): void => { if (turn === reveals) finish(); };
    const next = (): void => { if (turn === reveals) revealing = view.requestAnimationFrame(clear); };
    view.clearTimeout(timer);
    timer = view.setTimeout(clear, REVEAL_LIMIT_MS);
    void Promise.resolve(seen.ready).then(next, next);
  };
  const schedule = (): void => {
    view.clearTimeout(timer);
    if (dealt || to !== first) return;
    timer = view.setTimeout(deal, Math.max(0, dealAt - Number(clock.currentTime ?? 0)));
  };

  clock.onfinish = reveal;
  air.ownerDocument.addEventListener("visibilitychange", finish);
  // 창이 닫히면 비행 아바타가 제독이다. 붙들어 둔 제독을 놓아야 둘이 되지 않는다. 사람이 크기를 바꾸면 잰 자리가 맞지 않는다.
  const leaving = new MutationObserver(() => { if (shell.dataset.hopClosing || shell.dataset.gesture === "resize") finish(); });
  leaving.observe(shell, { attributes: true, attributeFilter: ["data-hop-closing", "data-gesture"] });
  if (fresh) deal();
  else schedule();

  return {
    fresh,
    turn() {
      if (ended) return;
      to = to === "flow" ? "chat" : "flow";
      waiting = false;
      reveals += 1;
      lift();
      if (to !== first) veil = curtain(from === "flow" ? flow : chat);
      else if (!dealt) veil = curtain(target);
      for (const animation of running) animation.updatePlaybackRate(to === first ? 1 : -1);
      if (managed) steer();
      schedule();
    },
    stop,
  };
}

/**
 * 닫혀 있던 창이 플로우로 열린다. 테두리는 창과 함께 보이고, 카드는 제독이 떠난 뒤 뛰어드는 사이에 펼친다.
 * 제독의 첫 장이 늦으면 카드도 함께 기다린다. 뛰어드는 제독이 없으면 바로 펼친다.
 */
export function openFlowMotion(parts: FlowMotionParts, onEnd: () => void): FlowMotion {
  const { shell } = parts;
  const doc = shell.ownerDocument;
  const view = doc.defaultView!;
  shell.dataset.flowMoving = "wait";
  let motion: FlowMotion | null = null;
  let frame = 0;
  let timer = 0;
  let limit = 0;
  const release = (): void => {
    view.cancelAnimationFrame(frame);
    view.clearTimeout(timer);
    view.clearTimeout(limit);
    timer = 0;
    flight.disconnect();
    doc.removeEventListener("visibilitychange", wait);
  };
  const begin = (): void => {
    release();
    motion = startFlowMotion(parts, "flow", { pieces: [], admiral: null }, true, onEnd);
  };
  const follow = (): void => {
    if (shell.dataset.hopOpening === undefined) begin();
    else if (shell.dataset.hopFlying !== undefined && !timer) timer = view.setTimeout(begin, OPENING_DEAL_MS);
  };
  const flight = new MutationObserver(follow);
  /** 숨어 있던 창은 보인 때부터 본다. */
  function wait(): void {
    release();
    if (doc.hidden) {
      doc.addEventListener("visibilitychange", wait);
      return;
    }
    limit = view.setTimeout(begin, OPENING_LEAVE_LIMIT_MS);
    // 창을 여는 비행은 이 그리기에서 함께 정해진다. 한 장 뒤에도 없으면 숨긴 제독처럼 비행 없이 열린 것이다.
    frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => {
        flight.observe(shell, { attributes: true, attributeFilter: ["data-hop-opening", "data-hop-flying"] });
        follow();
      });
    });
  }
  wait();
  return {
    fresh: true,
    turn: () => undefined,
    stop() {
      release();
      if (motion) motion.stop();
      else delete shell.dataset.flowMoving;
    },
  };
}

export interface FlowGhost { readonly outer: HTMLElement; readonly inner: HTMLElement; readonly box: Box; readonly tucked: boolean; readonly head: boolean }

export interface FlowGathered {
  readonly pieces: readonly FlowGhost[];
  /** 물러나는 대화에 앉아 있던 제독. */
  readonly admiral: FlowGhost | null;
}

/** 화면을 바꾸기 전에 지금의 모습을 담는다. */
export function gatherFlowScene(scene: FlowScene, root: HTMLElement, air: HTMLElement): FlowGathered {
  const copy = (piece: Piece): FlowGhost => ({ ...ghostOf(piece, root), box: piece.box, tucked: piece.tucked, head: piece.head });
  const seated = scene === "chat" ? findChatAdmiral(root)?.element : undefined;
  const origin = air.getBoundingClientRect();
  const rect = seated?.getBoundingClientRect();
  return {
    pieces: piecesOf(scene, root, air).sort((a, b) => b.box.y - a.box.y).slice(0, MOST_PIECES).map(copy),
    admiral: seated && rect
      ? copy({ element: seated, clip: "", tucked: false, head: true, box: { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height } })
      : null,
  };
}
