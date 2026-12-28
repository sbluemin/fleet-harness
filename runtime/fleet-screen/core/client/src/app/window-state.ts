import type { CompanionChatTarget, ScreenWindowHost } from "../../../../slots/index.js";
import { reuseEqual } from "../runtime/reuse-equal.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";

function placement(target: CompanionChatTarget) {
  return {
    card: target.card,
    quickSide: target.quickSide ?? "left",
    quickClosing: target.quickClosing === true,
    folding: target.folding === true,
    waysPlacement: target.ways ?? null,
    measured: target.measured === true,
    deck: target.deck ?? null,
    hop: target.hop ?? null,
    enlarge: target.enlarge ?? null,
    flowRequest: target.flowRequest ?? null,
    veil: target.veil ?? null,
    returned: target.returned ?? 0,
    seat: target.seat ?? null,
  };
}

/** 채팅을 끄는 한 걸음인가. 카드의 자리만 다르고 크기와 나머지는 모두 같다. */
function onlyMoved(from: CompanionChatTarget, to: CompanionChatTarget): boolean {
  if (to.talk.form !== "chat" || (from.card.x === to.card.x && from.card.y === to.card.y)) return false;
  const there = { ...from, card: { ...from.card, x: to.card.x, y: to.card.y } };
  return reuseEqual(there, to) === there;
}

export function createWindowState(host: ScreenWindowHost) {
  const store = createAdmiralTalkStore(placement(host.initialTarget), host.onTalk);
  store.follow(host.initialTarget);
  let last = host.initialTarget;
  let slide: ((card: CompanionChatTarget["card"]) => boolean) | null = null;
  return {
    host,
    store,
    /** 카드를 다시 그리지 않고 옮길 수 있으면 옮기고 참을 돌려주는 함수를 맡긴다. */
    onSlide(next: typeof slide) {
      slide = next;
    },
    follow(target: CompanionChatTarget) {
      const moved = onlyMoved(last, target);
      last = target;
      // 걸음마다 대화 전체를 다시 그리면 창이 커서보다 늦는다. 자리 말고 하나라도 다르면 전처럼 모두 다시 그린다.
      if (moved && slide?.(target.card)) {
        store.note({ card: target.card });
        return;
      }
      store.update(placement(target));
      store.follow(target);
    },
  };
}

export type WindowState = ReturnType<typeof createWindowState>;
