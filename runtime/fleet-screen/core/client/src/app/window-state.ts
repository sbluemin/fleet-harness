import type { CompanionChatTarget, ScreenWindowHost } from "../../../../slots/index.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";

function placement(target: CompanionChatTarget) {
  return {
    card: target.card,
    commodoreId: target.commodoreId ?? null,
    quickSide: target.quickSide ?? "left",
    quickClosing: target.quickClosing === true,
    folding: target.folding === true,
    waysPlacement: target.ways ?? null,
    measured: target.measured === true,
    deck: target.deck ?? null,
    chatClosing: target.chatClosing === true,
    flowRequest: target.flowRequest ?? null,
    veil: target.veil ?? null,
    returned: target.returned ?? 0,
    seat: target.seat ?? null,
    sidePanel: target.sidePanel ?? null,
    sideTalk: target.sideTalk ?? null,
    flowPopup: target.flowPopup ?? null,
    openSidePanel: target.openSidePanel ?? null,
  };
}

export function createWindowState(host: ScreenWindowHost) {
  const store = createAdmiralTalkStore(placement(host.initialTarget), host.onTalk);
  store.follow(host.initialTarget);
  return {
    host,
    store,
    follow(target: CompanionChatTarget) {
      store.update(placement(target));
      store.follow(target);
    },
  };
}

export type WindowState = ReturnType<typeof createWindowState>;
