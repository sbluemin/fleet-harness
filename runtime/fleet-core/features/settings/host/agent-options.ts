import { sanitizeAgentOptionsData, type AgentOptionsService, type DurableJsonStore } from "@fleet-console/infra";

import type { ConsoleSettingsData } from "./settings-domain.js";

/**
 * Agent 실행 옵션의 읽기·쓰기 창구. 저장 자리는 `settings.json`의 `agent` 섹션이고, 쓰는 쪽은 그 사실을 몰라도 된다.
 * 이미 만들어진 설정 저장소를 그대로 받는다. 여기서 두 번째 저장소를 만들면 같은 파일을 두 락 소유자가 다툰다.
 */
export function createAgentOptionsService(store: DurableJsonStore<ConsoleSettingsData>): AgentOptionsService {
  return {
    load: () => store.load().agent ?? {},
    update: (mutate) => store.update((current) => ({ ...current, agent: sanitizeAgentOptionsData(mutate(current.agent ?? {})).data })).agent ?? {},
  };
}
