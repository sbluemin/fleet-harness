import type { ConsoleClientCapabilities } from "./client-capabilities.js";
import type { ClientFeatureDescriptor } from "../../../../features/workspace/shared/feature-surfaces.js";

import { agentExecution, browserServices, installAgentExecution } from "../../../../features/execution/client/agent/index.js";
import { BrowserSessionHost } from "../../../../features/browser/client/browser-session-host.js";
import { installGlobalLinkRouter } from "../../../../features/browser/client/global-link-router.js";
import { connectChatSettings } from "../../../../features/execution/client/agent/chat-preferences.js";

/** Console의 필수 기능. 플러그인 로딩이나 install 성공 여부에 종속되지 않는다. */
export const consoleExecution: ClientFeatureDescriptor = {
  ...agentExecution,
  id: null,
  persistentComponents: [
    // Session 브라우저의 단축키 중계·엔진 가용성·shared 안내, 그리고 Desktop 이 넘긴 이미지의 입력창 전달.
    { id: "browser-session-host", render: (ctx) => <BrowserSessionHost language={ctx.language} services={browserServices} /> },
  ],
};

export function installConsoleExecution(ctx: ConsoleClientCapabilities): () => void {
  connectChatSettings(ctx.settings);
  // 문서 수준 링크 라우터 — Console 수명 동안 한 번 선다.
  installGlobalLinkRouter();
  const disposeAgent = installAgentExecution(ctx);
  return () => {
    if (typeof disposeAgent === "function") disposeAgent();
  };
}
