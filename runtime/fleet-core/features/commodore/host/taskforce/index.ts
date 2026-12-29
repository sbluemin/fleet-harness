import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import path from "node:path";

import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";

import { COMMODORE_CHANNEL, type CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { TaskforceEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { createTaskforceRoutes, type TaskforceRoute, type TaskforceRouteHooks } from "./routes.js";
import { createTaskforceStore, type TaskforceStore } from "./store.js";

export type { TaskforceStore } from "./store.js";
export type { TaskforceRoute, TaskforceRouteHooks } from "./routes.js";
export { TaskforceStoreError } from "../errors.js";

export interface TaskforceFeatureDeps {
  readonly consoleDataDir: string;
  readonly events: EventPort;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  /** 아는 사령관인가 — TF 성원 검증이 여기에 기대어 선다. */
  readonly isKnownCommodore?: (commodoreId: string) => boolean;
  /** 전역 설치 플러그인 조회 — 설치된 플러그인만 참조로 허용한다. */
  readonly resolveGlobalPlugin?: (pluginId: string) => { readonly id: string; readonly label: string } | null;
  /** TF가 지워진 뒤 사이드바 한 줄을 걷는 조합의 뒷정리 — 순서·섹션 소속에서 id를 뺀다. */
  readonly onDeleted?: (taskforceId: string) => void;
  readonly fleet?: TaskforceRouteHooks["fleet"];
}

/**
 * TaskForce 호스트 — 사령관 feature가 명시적 의존성 객체로 꽂는 조합이다.
 * 사건은 사령관과 같은 `commodore` 채널로 나가고, TF 내용은 사령관 1:1 기록에
 * 절대 닿지 않는다(저장소가 분리돼 있다).
 */
export function createTaskforceFeature(deps: TaskforceFeatureDeps): {
  readonly store: TaskforceStore;
  readonly routes: readonly TaskforceRoute[];
} {
  const emit = (event: TaskforceEvent | CommodoreEvent) => {
    deps.events.publish(COMMODORE_CHANNEL, event);
  };
  const store = createTaskforceStore({ root: path.join(deps.consoleDataDir, CONSOLE_DATA_DIRECTORIES.taskforce), emit });
  const routes = createTaskforceRoutes(
    { host: { http: deps.http, security: deps.security } },
    store,
    { ...(deps.isKnownCommodore ? { isKnownCommodore: deps.isKnownCommodore } : {}), ...(deps.resolveGlobalPlugin ? { resolveGlobalPlugin: deps.resolveGlobalPlugin } : {}), ...(deps.onDeleted ? { onDeleted: deps.onDeleted } : {}), ...(deps.fleet ? { fleet: deps.fleet } : {}) },
  );
  return { store, routes };
}
