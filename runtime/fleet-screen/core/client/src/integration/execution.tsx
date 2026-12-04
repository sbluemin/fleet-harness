import type { ConsoleClientCapabilities } from "./client-capabilities.js";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { getGlobalSettingsStoreState, subscribe } from "../../../../features/settings/client/global-settings-store.js";
import type { ClientFeatureDescriptor } from "../../../../features/workspace/shared/feature-surfaces.js";

import { agentAttentionNotification, agentObjectiveKind, agentExecution, agentSettingsSection, browserServices, generalSettingsSection, installAgentExecution } from "../../../../features/execution/client/agent/index.js";
import { BrowserSessionHost } from "../../../../features/browser/client/browser-session-host.js";
import { installGlobalLinkRouter } from "../../../../features/browser/client/global-link-router.js";
import { getViewModeSnapshot } from "./view-mode-store.js";
import { preloadTerminalFallbackFonts } from "../../../../features/execution/client/terminal/shared/terminal-fallback-fonts.js";
import { connectTerminalFontSettings, connectTerminalSettings } from "../../../../features/execution/client/terminal/shared/terminal-preferences.js";
/* 한글 등폭 폴백의 실체. unicode-range로 쪼갠 청크판(400.css/700.css)이 아니라 한글 서브셋
   통짜판을 쓴다 — WebGL glyph atlas는 글리프를 처음 그릴 때 래스터화해 캐시하는데, 그 atlas는
   같은 설정의 터미널들이 모듈 레벨에서 공유하므로 한 터미널이 비울 수 없다(terminal-surface의
   clearTextureAtlas 주석). 즉 폰트가 늦게 도착하면 첫 한글이 폴백 글리프로 구워져 그대로 남는다.
   통짜 @font-face라야 open 직전에 한 번 선대기해 그 경합을 없앨 수 있다. */
import "../../../../features/execution/client/terminal/assets/fonts/symbols-nerd-font-mono.css";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";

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
    // 모바일 compact 첫 화면은 터미널을 쓰지 않으므로 1.15MB Nerd Font·CJK 폴백 선로드를 미룬다.
    // 터미널이 실제로 열릴 때는 terminal-surface가 waitForTerminalFallbackFonts()로 대기한다.
    if (getViewModeSnapshot().effective !== "mobile") {
      void preloadTerminalFallbackFonts();
    }
    connectTerminalSettings(ctx.settings);
    connectTerminalFontSettings({
      read: () => getGlobalSettingsStoreState().state?.fonts ?? DEFAULT_FONTS,
      subscribe,
    });
    // 문서 수준 링크 라우터 — Console 수명 동안 한 번 선다.
    installGlobalLinkRouter();
    const disposeAgent = installAgentExecution(ctx);
    return () => {
      if (typeof disposeAgent === "function") disposeAgent();
    };
}
