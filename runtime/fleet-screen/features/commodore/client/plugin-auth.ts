import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { CommodorePluginAuthView, PluginServerAuthView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { postCommodorePlugins } from "./commodore-state.js";
import { useGlobalPlugins } from "./global-plugins.js";

/** 전역 설치 플러그인의 MCP 인증·키 상태. 머신마다 따로 두고, 플러그인 화면과 머신 목록이 함께 읽는다. */
interface PluginAuthState {
  readonly view: CommodorePluginAuthView | null;
  readonly unavailable: boolean;
}
interface PluginAuthBucket {
  state: PluginAuthState;
  /** 마지막으로 물은 설치 목록. 같은 목록이면 머신 목록이 다시 묻지 않는다. */
  key: string;
  /** 늦게 도착한 옛 응답은 순서 번호로 버린다. */
  sent: number;
  applied: number;
  disposed: boolean;
  readonly listeners: Set<() => void>;
}
const EMPTY: PluginAuthState = { view: null, unavailable: false };
const buckets = createServerBucket<PluginAuthBucket>({
  key: "commodore:plugin-auth",
  create: () => ({ state: EMPTY, key: "", sent: 0, applied: 0, disposed: false, listeners: new Set() }),
  dispose: (bucket) => { bucket.disposed = true; bucket.listeners.clear(); },
});

function publish(bucket: PluginAuthBucket, state: PluginAuthState): void {
  if (bucket.disposed) return;
  bucket.state = state;
  for (const listener of [...bucket.listeners]) listener();
}

/** 요청을 보내기 전에 부르고, 돌려받은 함수로 응답을 적용한다. */
export function trackPluginAuth(server: ServerStore | null): (next: CommodorePluginAuthView) => void {
  const bucket = buckets.of(server);
  const seq = ++bucket.sent;
  return (view) => {
    if (seq < bucket.applied) return;
    bucket.applied = seq;
    publish(bucket, { view, unavailable: false });
  };
}

/** `installedKey`가 비면 설치한 플러그인이 없는 것이라 묻지 않는다. */
export async function loadPluginAuth(installedKey: string, refresh: boolean, server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  bucket.key = installedKey;
  const apply = trackPluginAuth(server);
  const seq = bucket.sent;
  if (!installedKey) { bucket.applied = seq; publish(bucket, EMPTY); return; }
  try {
    apply(await postCommodorePlugins<CommodorePluginAuthView>("/commodore/plugins/auth/status", refresh ? { refresh } : {}, server));
  } catch {
    if (seq === bucket.sent) publish(bucket, { ...bucket.state, unavailable: true });
  }
}

export function usePluginAuthState(): PluginAuthState {
  const bucket = buckets.of(useMachine());
  const subscribe = useCallback((listener: () => void) => {
    bucket.listeners.add(listener);
    return () => { bucket.listeners.delete(listener); };
  }, [bucket]);
  const read = useCallback(() => bucket.state, [bucket]);
  return useSyncExternalStore(subscribe, read, read);
}

export function serverIsUnreachable(server: PluginServerAuthView): boolean {
  return server.state === "failed" && (server.failure === "unreachable" || server.failure === "timeout");
}

export function serverNeedsAttention(server: PluginServerAuthView): boolean {
  if (serverIsUnreachable(server)) return false;
  return server.state === "needs-auth" || server.state === "key-needed" || server.state === "failed";
}

/** 이 머신에 인증이나 키를 기다리는 플러그인이 있는가. 설치 목록이 바뀔 때만 묻는다. */
export function usePluginAuthNeeded(): boolean {
  const server = useMachine();
  const { view: installed } = useGlobalPlugins();
  const { view } = usePluginAuthState();
  const key = installed?.plugins.join("\n") ?? null;
  useEffect(() => {
    if (key !== null && buckets.of(server).key !== key) void loadPluginAuth(key, false, server);
  }, [key, server]);
  return view?.plugins.some((plugin) => plugin.servers.some(serverNeedsAttention)) ?? false;
}
