import { subscribeConsoleChannel } from "../integration/objective-records-sse.js";
import "@fontsource-variable/manrope";
// Pretendard dynamic subset: 한글 폴백 서체 — 브라우저가 unicode-range로 필요한 subset woff2만 내려받는다.
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
// Nanum Gothic Coding: --font-code의 한글 폴백. JetBrains Mono·ui-monospace·SF Mono·Menlo 어느 것도 한글
// 글리프가 없어 이 서체가 없으면 코드 표면의 한글만 OS 비례폭 고딕으로 새어 나간다.
// 터미널 플러그인이 같은 서체를 xterm용으로 싣지만, 토큰의 폴백은 토큰을 정의하는 코어가 소유한다.
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import "../styles/theme.css";
import "../styles/mobile-press.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/settings/client/settings-pane.css";
import { App } from "./app.js";
import { readHostPickerSurface } from "../chrome/components/command-band-system-cluster.js";
import { HostPickerScreen } from "../../../../features/remote-access/client/host-picker-surface.js";
import "../../../../features/remote-access/client/console-section.css";
import { fetchGlobalSettingsState } from "../../../../features/settings/client/global-settings-api.js";
import { failGlobalSettingsLoad, hydrateGlobalSettings } from "../../../../features/settings/client/global-settings-store.js";
import { connectObjectiveRecordsSse, installObjectiveRecordsSseWake, refreshObserverStatus } from "../integration/objective-records-sse.js";
import { installObjectiveArchive } from "../integration/objective-archive.js";
import { installModelRosterSync } from "../../../../features/ai-gateway/client/model-roster-store.js";
import { installModalOpenMarker } from "../integration/modal-open-marker.js";
import { startBootSnapshots } from "../integration/boot-schedule.js";
import { announceDesktopReady } from "../integration/desktop-ready.js";
import { loadFeatureRegistry, FeatureRegistryProvider } from "../integration/feature-registry.js";
import { bindGroupClusterSource, GroupClusterProvider } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { ComposerTopEntriesProvider } from "../../../../features/execution/client/agent/chat/composer-top-entries.js";
import { migrateStoredCommissioningSeen, readServerInjectedTheme, readStoredThemeHint, setActiveTheme } from "../integration/store.js";
import { installMobileConsoles } from "../integration/mobile-consoles-store.js";
import { installMobileAppearance } from "../integration/mobile-appearance-store.js";
import { bindConversationSurfaceLayout } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getRailStoreSnapshot } from "../chrome/rail/rail-store.js";
import { closeTheaterInbox, readTheaterInboxState } from "../../../../features/workspace/client/theater-inbox/store.js";

// 서버 주입이 첫 페인트의 권위값이며 theme-hint는 미주입 서빙 경로의 폴백이다.
setActiveTheme(readServerInjectedTheme() ?? readStoredThemeHint() ?? "dark");
installMobileAppearance();
installMobileConsoles();
installModalOpenMarker();

const app = document.querySelector("#app");
const hostPicker = app ? readHostPickerSurface(location.search) : null;
const auxiliary = hostPicker !== null;

const registryPromise = app && !auxiliary ? loadFeatureRegistry() : null;
if (app && !auxiliary) startBootSnapshots();

let migration = Promise.resolve(false);
try {
  const settings = await fetchGlobalSettingsState();
  setActiveTheme(settings.theme);

  hydrateGlobalSettings(settings);
  // 이관은 설정 수화 뒤여야 하지만 레지스트리와는 무관하다. 그리기 전에만 모으면 된다.
  migration = migrateStoredCommissioningSeen();
} catch (error) {
  failGlobalSettingsLoad(error);
  // 서버 미응답 시 기본 Theme 및 Manrope UI font를 유지한다.
}

if (app && hostPicker) {
  document.documentElement.dataset.hostPicker = "true";
  // 옛 원격이 부르는 집 목록에도 설정한 Console 이름을 수화한다.
  refreshObserverStatus();
  createRoot(app).render(
    <StrictMode>
      <BrowserRouter basename="/console">
        <HostPickerScreen surface={hostPicker} />
      </BrowserRouter>
    </StrictMode>,
  );
} else if (app && registryPromise) {
  const registry = await registryPromise;
  bindConversationSurfaceLayout({
    onLeaveDesktop: (surface) => {
      const descriptor = registry.conversationSurfaces.find((candidate) => candidate.id === surface.surfaceId);
      if (!descriptor?.onLeaveDesktop) return;
      const tabId = getRailStoreSnapshot().activePanelId;
      // 같은 Theater 의 Inbox 문맥도 남아 있다 — 표면이 착지를 맡으면 Inbox 가 뒤늦게 기본 칸으로 덮지 않게 함께 걷는다.
      if (readTheaterInboxState()?.theaterId === surface.params.theaterId) closeTheaterInbox();
      descriptor.onLeaveDesktop({ params: surface.params, tabId });
    },
  });
  await migration;
  // 대화 중심 화면의 본문 렌더러·「구성원」 탭 등록은 훅 밖에서 목표 묶음을 읽는다 — Provider 와 같은 원천을 묶는다.
  bindGroupClusterSource(registry.objectiveRecordClusters);
  // 보관함의 수와 목록 — 보관된 Objective은 일반 목록에 없으므로 자기 사건으로 따라간다.
  // 첫 읽기는 데스크톱 차선이 열려 있을 때 목록·ready보다 뒤로 밀린다.
  installObjectiveArchive(subscribeConsoleChannel);
  // 모델 로스터 변경(다른 탭·기기의 AI Gateway 저장)이 운영 카탈로그와 모든 모델 선택지를 다시 읽게 한다.
  installModelRosterSync();
  connectObjectiveRecordsSse();
  installObjectiveRecordsSseWake();
  announceDesktopReady();
  createRoot(app).render(
    <StrictMode>
      <BrowserRouter basename="/console">
        <FeatureRegistryProvider value={registry}>
          <ComposerTopEntriesProvider value={registry.composerTopEntries}>
            <GroupClusterProvider value={registry.objectiveRecordClusters}><App /></GroupClusterProvider>
          </ComposerTopEntriesProvider>
        </FeatureRegistryProvider>
      </BrowserRouter>
    </StrictMode>,
  );
}
