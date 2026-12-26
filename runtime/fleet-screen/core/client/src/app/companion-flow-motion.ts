/**
 * 제독이 대화를 거두고 플로우를 펼치는 움직임. 말풍선과 카드는 복사본이 날고, 진짜는 도착할 때까지 자리만 지킨다.
 * 모든 움직임이 한 시간축에 있어, 도중에 다시 누르면 방향만 뒤집어 지금 보이는 곳에서 되돌아간다.
 */
import { pictureOf } from "./companion-partner-header.js";

export type FlowScene = "chat" | "flow";

const GATHER_MS = 380;
const DEAL_MS = 460;
/** 제독이 자리를 떠난 뒤에 거두기 시작한다. */
const GATHER_AT_MS = 90;
const DEAL_AT_MS = 360;
/** 닫혀 있던 창이 플로우로 열리면 거둘 것이 없다. */
const DEAL_FRESH_AT_MS = 300;
/** 하나씩 늦추는 간격과, 많을 때 모두 합한 한도. */
const PACE_MS = 30;
const SPREAD_MS = 230;
/** 다 내놓은 제독이 대화로 돌아가는 때. */
const SEAT_BACK_AT_MS = 440;
const PUFF_MS = 620;
const FADE_MS = 260;
const GATHERED_SCALE = 0.04;
/** 이보다 많으면 멀리 있는 것은 함께 흐려진다. */
const MOST_PIECES = 24;

const CHAT_PIECES = [
  ".group-chat-column > *:not([data-virtual-spacer], .agent-chat-sr-only, .group-chat-empty-surface)",
  ".admiral-thought-wrap", ".admiral-welcome-title", ".admiral-welcome-body", ".admiral-welcome-create",
  ".group-chat-dock", ".companion-goal", ".companion-notice-cards", ".context-rail-stack",
  ".companion-partner > .avatar-context-trigger", ".companion-partner-side.is-wait",
  // 제독은 스스로 옮겨 간다. 다른 상대의 얼굴만 함께 거둔다.
  ".companion-partner-avatar:not(:has(.admiral-avatar))",
].join(", ");
const FLOW_PIECES = [
  "[data-command-board-card]", ".command-board-col-empty", ".command-board-col-quick-add", ".command-board-col-head",
  ".command-board-lane-head", ".command-board-empty-card", ".command-board-empty-strip",
].join(", ");
/** 좁은 창에서 카드를 모두 덮는 상세. */
const FLOW_DETAIL = ".command-board-dock-panel";
/** 제자리에서 나타나는 플로우의 테두리. */
const FLOW_FRAME = ".command-board-shell-bar, .command-board-narrow-cols, .command-board-active-filters, .command-board-dock, .command-board-swim-sticky";
const AVATAR = ".mongle-avatar, .admiral-avatar";

interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
interface Piece { readonly element: HTMLElement; readonly box: Box; readonly clip: string }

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
    const cut = [top - rect.top, rect.right - right, rect.bottom - bottom, left - rect.left];
    pieces.push({
      element,
      box: { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height },
      clip: cut.some((value) => value > 1) ? `inset(${cut.map((value) => `${Math.max(0, value)}px`).join(" ")})` : "",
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
function ghostOf({ element, box, clip }: Piece, root: HTMLElement): { readonly outer: HTMLElement; readonly inner: HTMLElement } {
  const doc = element.ownerDocument;
  const copy = element.cloneNode(true) as HTMLElement;
  copyLooks(element, copy);
  copy.style.cssText += `;position: relative; inset: auto; margin: 0; box-sizing: border-box; width: ${box.width}px; height: ${box.height}px; max-width: none; max-height: none; transform: none; opacity: 1; clip-path: ${clip || "none"};`;
  let top: HTMLElement = copy;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const husk = parent.cloneNode(false) as HTMLElement;
    husk.style.setProperty("display", "contents", "important");
    husk.dataset.husk = "";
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
  inner.append(top);
  outer.append(inner);
  return { outer, inner };
}

/**
 * 화면을 바꾼 직후, 아직 그려지기 전에 부른다. `gathered`는 바꾸기 전에 담아 둔 조각이다.
 * `fresh`이면 닫혀 있던 창이 플로우로 열린 것이라 펼치기만 한다.
 */
export function startFlowMotion(parts: FlowMotionParts, first: FlowScene, gathered: readonly FlowGhost[], fresh: boolean, onEnd: (scene: FlowScene) => void): FlowMotion {
  const { shell, chat, flow, admiral, air } = parts;
  const view = air.ownerDocument.defaultView!;
  const dealAt = fresh ? DEAL_FRESH_AT_MS : DEAL_AT_MS;
  const total = dealAt + SPREAD_MS + DEAL_MS;
  const from: FlowScene = first === "flow" ? "chat" : "flow";
  const running = new Set<Animation>();
  let to = first;
  let dealt = false;
  let ended = false;
  let timer = 0;

  /** 시간축의 `at`에서 시작해 `duration` 동안 움직인다. 모두 같은 때에 끝나야 함께 되감긴다. */
  const play = (element: Element, frames: Keyframe[], at: number, duration: number, easing = "linear", fill: FillMode = "both"): void => {
    const animation = element.animate(frames, { delay: at, duration, endDelay: Math.max(0, total - at - duration), easing, fill });
    animation.currentTime = clock.currentTime;
    running.add(animation);
  };
  /** `until`까지만 `opacity`로 붙든다. */
  const hold = (element: Element, opacity: number, until: number): void => play(element, [{ opacity }, { opacity }], 0, until, "linear", "backwards");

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
  const near = [...gathered].sort((a, b) => b.box.y + b.box.height - a.box.y - a.box.height);
  near.forEach(({ outer, inner, box }, index) => {
    const { dx, dy } = toHand(box);
    const at = (from === "chat" ? GATHER_AT_MS : 0) + index * pace(near.length);
    air.append(outer);
    outer.style.opacity = "1";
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
  let veil: Animation | null = curtain(target);
  const lift = (): void => { veil?.cancel(); veil = null; };

  // 제독은 왼쪽 아래에서 거두고 펼친 뒤에야 대화로 돌아간다. 두 자리가 한 값으로 함께 바뀌어야 둘이 되거나 사라지지 않는다.
  let beat = 0;
  const sitAdmiral = (): void => {
    const back = to === "chat" && first === "chat" && Number(clock.currentTime ?? 0) >= SEAT_BACK_AT_MS;
    shell.dataset.flowSeat = back ? "chat" : "corner";
  };
  const keepSeat = (): void => {
    sitAdmiral();
    beat = view.requestAnimationFrame(keepSeat);
  };
  if (!fresh) keepSeat();
  const body = admiral.firstElementChild;
  if (body) {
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
    if (first === "flow") for (const element of flow.querySelectorAll(FLOW_FRAME)) play(element, [{ opacity: 0 }, { opacity: 1 }], dealAt, FADE_MS, "ease-out", "backwards");
    // 얼굴까지 다 그려진 지금 복사한다. 위에서부터 놓인다.
    const pieces = piecesOf(first, target, air).sort((a, b) => a.box.y - b.box.y).slice(0, MOST_PIECES);
    // 가장자리에 걸쳐 날지 않는 것은 나머지가 놓일 즈음 제자리에서 나타난다.
    const flying = new Set(pieces.map(({ element }) => element));
    const frame = shell.getBoundingClientRect();
    for (const element of target.querySelectorAll<HTMLElement>(first === "flow" ? FLOW_PIECES : CHAT_PIECES)) {
      if (flying.has(element) || pieces.some((piece) => piece.element.contains(element))) continue;
      const { top, right, bottom, left } = element.getBoundingClientRect();
      if (right <= frame.left || left >= frame.right || bottom <= frame.top || top >= frame.bottom) continue;
      play(element, [{ opacity: 0 }, { opacity: 1 }], dealAt + FADE_MS, FADE_MS, "ease-out", "backwards");
    }
    const ghosts = pieces.map((piece) => ghostOf(piece, target));
    pieces.forEach(({ element, box }, index) => {
      const { outer, inner } = ghosts[index]!;
      const { dx, dy } = toHand(box);
      const at = dealAt + index * pace(pieces.length);
      air.append(outer);
      hold(outer, 1, at + DEAL_MS);
      hold(element, 0, at + DEAL_MS);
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
    delete shell.dataset.flowSeat;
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
    const landed = to;
    stop();
    onEnd(landed);
  }
  const schedule = (): void => {
    view.clearTimeout(timer);
    if (dealt || to !== first) return;
    timer = view.setTimeout(deal, Math.max(0, dealAt - Number(clock.currentTime ?? 0)));
  };

  clock.onfinish = finish;
  air.ownerDocument.addEventListener("visibilitychange", finish);
  // 창이 닫히면 비행 아바타가 제독이다. 붙들어 둔 제독을 놓아야 둘이 되지 않는다. 사람이 크기를 바꾸면 잰 자리가 맞지 않는다.
  const leaving = new MutationObserver(() => { if (shell.dataset.hopClosing || shell.dataset.gesture === "resize") finish(); });
  leaving.observe(shell, { attributes: true, attributeFilter: ["data-hop-closing", "data-gesture"] });
  schedule();

  return {
    fresh,
    turn() {
      if (ended) return;
      to = to === "flow" ? "chat" : "flow";
      sitAdmiral();
      lift();
      if (to !== first) veil = curtain(from === "flow" ? flow : chat);
      else if (!dealt) veil = curtain(target);
      for (const animation of running) animation.updatePlaybackRate(to === first ? 1 : -1);
      schedule();
    },
    stop,
  };
}

export interface FlowGhost { readonly outer: HTMLElement; readonly inner: HTMLElement; readonly box: Box }

/** 화면을 바꾸기 전에 지금의 모습을 담는다. */
export function gatherFlowScene(scene: FlowScene, root: HTMLElement, air: HTMLElement): readonly FlowGhost[] {
  return piecesOf(scene, root, air)
    .sort((a, b) => b.box.y - a.box.y)
    .slice(0, MOST_PIECES)
    .map((piece) => ({ ...ghostOf(piece, root), box: piece.box }));
}
