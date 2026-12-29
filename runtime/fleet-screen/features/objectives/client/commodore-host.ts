import { useEffect, useSyncExternalStore } from "react";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";

let host: CommodoreClientHost | undefined;
export const commodoreIds = () => host?.ids() ?? [];
let revision = 0;
const listeners = new Set<() => void>();
const conversationListeners = new Set<() => void>();
const changed = () => {
  revision += 1;
  if (boards.size > 0) {
    const liveIds = new Set(host?.ids() ?? []);
    for (const id of [...boards.keys()]) {
      if (!liveIds.has(id)) boards.delete(id);
    }
  }
  for (const listener of listeners) listener();
};
const conversationChanged = () => { for (const listener of conversationListeners) listener(); };

export function installCommodoreHost(next: CommodoreClientHost | undefined): () => void {
  host = next;
  boards.clear();
  const off = next?.subscribe(changed);
  const offConversation = next?.subscribeConversation(conversationChanged);
  changed(); conversationChanged();
  return () => { off?.(); offConversation?.(); if (host === next) { host = undefined; boards.clear(); } changed(); conversationChanged(); };
}

export const subscribeCommodore = (listener: () => void, server?: ServerStore) => {
  // 보고 있지 않은 머신의 사령관은 호스트에서 바로 듣는다.
  if (server && server !== getActiveServer()) return host?.subscribe(listener, server) ?? (() => undefined);
  listeners.add(listener); return () => { listeners.delete(listener); };
};
export const commodoreRevision = (server?: ServerStore | null) => server && server !== getActiveServer() ? host?.revision() ?? 0 : revision;
const EMPTY = { commodoreId: "", active: false, stalled: [] as readonly string[], enabled: false, peek: false, view: null, asks: [] };
export const commodoreBoardOf = (commodoreId: string, server?: ServerStore | null) => host?.read(commodoreId, server) ?? EMPTY;
export const readCommodore = commodoreBoardOf;

/**
 * 줄이 읽는 사령관 별칭 — 호스트가 준 스냅샷의 사령관 UUID 속성이다. 없거나 아직 읽지 않았으면 null.
 * 사이드바 줄·전환 목록과 말풍선 머리가 이 하나로 별칭을 읽는다.
 */
export function commodoreAliasOf(commodoreId: string, server?: ServerStore | null): string | null {
  return commodoreBoardOf(commodoreId, server).view?.state.alias ?? null;
}

export const openAsks = (commodoreId: string | null) => commodoreId ? host?.read(commodoreId).asks ?? EMPTY.asks : EMPTY.asks;
export const loadCommodoreHost = (commodoreId: string) => host?.load(commodoreId);
export const commodoreLanguage = () => host?.language();
export const isCommodoreConversationActive = () => host?.conversationActive() ?? false;
export const subscribeCommodoreConversationActive = (listener: () => void) => { conversationListeners.add(listener); return () => { conversationListeners.delete(listener); }; };
export const openCommodoreConversation = (commodoreId: string, options?: Parameters<CommodoreClientHost["open"]>[1]) => host?.open(commodoreId, options) ?? false;
export const openCommodoreLog = (commodoreId: string) => { host?.open(commodoreId, { tab: "log" }); };
export const openCommodoreMobile = (tab: "log" | "info" | "memory" | "settings" | "goals", commodoreId: string | null) => { if (commodoreId) host?.open(commodoreId, { tab, mobile: true }); };

const boards = new Map<string, { readonly key: string; readonly value: { readonly active: boolean; readonly stalled: readonly string[] } }>();
function boardSnapshot(commodoreId: string) {
  const { active, stalled } = commodoreBoardOf(commodoreId);
  const key = `${active}:${stalled.join(",")}`;
  const hit = boards.get(commodoreId);
  if (hit?.key === key) return hit.value;
  const value = { active, stalled };
  boards.set(commodoreId, { key, value });
  return value;
}

export function useCommodoreBoard(commodoreId: string) {
  const result = useSyncExternalStore(subscribeCommodore, () => boardSnapshot(commodoreId), () => boardSnapshot(commodoreId));
  const enabled = useSyncExternalStore(subscribeCommodore, () => commodoreBoardOf(commodoreId).enabled, () => commodoreBoardOf(commodoreId).enabled);
  useEffect(() => { if (enabled && commodoreId) void host?.load(commodoreId); }, [enabled, commodoreId]);
  return result;
}
