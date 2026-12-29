import { useMemo, type ReactNode } from "react";
import { useFleetLead } from "./fleet-lead.js";
import { ScreenRuntimeProvider, useOptionalActiveServerStore, useOptionalScreenRuntime } from "./screen-context.js";

/**
 * 다른 머신을 직접 골라 서 있는 동안에도 제독의 화면은 대표의 사령관과 목표를 읽는다.
 * 이미 대표를 보고 있으면 아무것도 바꾸지 않는다.
 */
export function FleetLeadScope({ children }: { readonly children: ReactNode }) {
  const runtime = useOptionalScreenRuntime();
  const active = useOptionalActiveServerStore();
  const lead = useFleetLead();
  const value = useMemo(() => runtime && lead && lead !== active ? {
    ...runtime,
    servers: { ...runtime.servers, activeId: { get: () => lead.id, subscribe: () => () => undefined }, getActive: () => lead },
  } : null, [active, lead, runtime]);
  return value ? <ScreenRuntimeProvider value={value}>{children}</ScreenRuntimeProvider> : children;
}
