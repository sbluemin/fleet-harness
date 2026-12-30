import { onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";

/** 머신마다 사령관이 바뀐 횟수. 묶음 계산이 다시 셀 때를 안다. */
const revisions = createServerBucket({ key: "objectives:commodore-revision", create: () => ({ value: 0 }) });

let host: CommodoreClientHost | undefined;
const listeners = new Set<() => void>();
const conversationListeners = new Set<() => void>();
const conversationChanged = () => { for (const listener of conversationListeners) listener(); };

function changed(server: ServerStore): void {
  revisions.of(server).value += 1;
  for (const listener of listeners) listener();
}

export function installCommodoreHost(next: CommodoreClientHost | undefined): () => void {
  host = next;
  const off = next && onEveryMachine((server) => {
    changed(server);
    return next.subscribe(() => changed(server), server);
  });
  const offConversation = next?.subscribeConversation(conversationChanged);
  conversationChanged();
  return () => {
    off?.();
    offConversation?.();
    if (host === next) host = undefined;
    for (const listener of listeners) listener();
    conversationChanged();
  };
}

/** 함대의 어느 머신이든 사령관이 바뀌면 부른다. */
export const subscribeCommodore = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const commodoreRevision = (server: ServerStore | null) => revisions.of(server).value;
const EMPTY = { commodoreId: "", active: false, stalled: [] as readonly string[], enabled: false, peek: false, view: null, asks: [] };
export const commodoreBoardOf = (commodoreId: string, server: ServerStore | null) => host?.read(commodoreId, server) ?? EMPTY;

/**
 * 줄이 읽는 사령관 별칭 — 호스트가 준 스냅샷의 사령관 UUID 속성이다. 없거나 아직 읽지 않았으면 null.
 * 사이드바 줄·전환 목록과 말풍선 머리가 이 하나로 별칭을 읽는다.
 */
export function commodoreAliasOf(commodoreId: string, server: ServerStore | null): string | null {
  return commodoreBoardOf(commodoreId, server).view?.state.alias ?? null;
}

export const openAsks = (commodoreId: string | null, server: ServerStore | null) => commodoreId ? host?.read(commodoreId, server).asks ?? EMPTY.asks : EMPTY.asks;
export const loadCommodoreHost = (commodoreId: string, server: ServerStore | null) => host?.load(commodoreId, server);
export const commodoreLanguage = () => host?.language();
export const isCommodoreConversationActive = () => host?.conversationActive() ?? false;
export const subscribeCommodoreConversationActive = (listener: () => void) => { conversationListeners.add(listener); return () => { conversationListeners.delete(listener); }; };
export const openCommodoreConversation = (commodoreId: string, options?: Parameters<CommodoreClientHost["open"]>[1]) => host?.open(commodoreId, options) ?? false;
export const openCommodoreMobile = (tab: "log" | "info" | "memory" | "settings" | "goals", commodoreId: string | null) => { if (commodoreId) host?.open(commodoreId, { tab, mobile: true }); };
