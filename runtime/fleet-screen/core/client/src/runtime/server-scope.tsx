import { useMemo, type ReactNode } from "react";
import { ScreenRuntimeProvider, useOptionalScreenRuntime } from "./screen-context.js";
import type { ServerStore } from "./server-store.js";

/**
 * 안쪽의 훅이 화면의 서버 대신 `server` 의 상태를 읽게 한다. 화면의 서버 자체는 바뀌지 않는다.
 * `null` 이면 그대로 둔다. 서버를 오가도 안쪽이 다시 마운트되지 않게 감싸는 모양은 늘 같다.
 */
export function ServerScope({ server, children }: { readonly server: ServerStore | null; readonly children: ReactNode }) {
  const runtime = useOptionalScreenRuntime();
  const value = useMemo(() => runtime && server ? {
    ...runtime,
    servers: { ...runtime.servers, activeId: { get: () => server.id, subscribe: () => () => undefined }, getActive: () => server },
  } : runtime, [runtime, server]);
  return value ? <ScreenRuntimeProvider value={value}>{children}</ScreenRuntimeProvider> : children;
}
