import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { getBrowserEngineSnapshot, useBrowserEngine } from "../../browser/client/browser-engine.js";
import { openFleetChromeSettings } from "../../browser/client/fleet-chrome-recovery.js";
import { ComposerRefIcon } from "../../execution/client/composer-primitives/inline-ref-icons.js";
import { useGlobalSettingsStore } from "../../settings/client/global-settings-store.js";
import { browserSettingsSectionVisible, readNativeBrowserSettingsCapability, useNativeBrowserSettingsCapability } from "../../settings/client/sections.js";
import type { FeatureCardContentProps, FeatureCardLinkProps } from "./feature-cards.js";
import "./fleet-chrome-intro.css";

export function shouldShowFleetChromeIntro(state: GlobalSettingsState): boolean {
  return browserSettingsSectionVisible({ ...readNativeBrowserSettingsCapability(), state, engine: getBrowserEngineSnapshot() });
}

function useFleetChromeCopy() {
  return useConsoleLocale() === "ko" ? {
    eyebrow: "새 기능",
    title: "Chrome에서 하던 일을 사령관에게 맡겨 보세요",
    chrome: { name: "플릿 크롬", detail: "내 Chrome에 열어 둔 탭과 로그인 상태를 그대로 써요." },
    browser: { name: "플릿 브라우저", detail: "플릿 안에서 별도의 탭과 로그인 상태를 써요." },
    group: "사령관마다 Chrome 탭 그룹이 생겨요. 지휘관과 구성원은 소속 사령관의 그룹에 있는 탭만 함께 쓸 수 있어요.",
    setup: <><strong>Fleet Desktop의 설정 › 브라우저</strong>에서 플릿 크롬 확장 프로그램을 연결하세요.</>,
    link: "플릿 크롬 설정 열기",
  } : {
    eyebrow: "New feature",
    title: "Let your Commodore pick up where you left off in Chrome",
    chrome: { name: "Fleet Chrome", detail: "Use your open tabs and existing sign-ins in Google Chrome." },
    browser: { name: "Fleet Browser", detail: "Use separate tabs and sign-ins inside Fleet." },
    group: "Each Commodore has a Chrome tab group. Its Commanders and members can only access tabs in that group.",
    setup: <>In Fleet Desktop, go to <strong>Settings › Browser</strong> to connect the Fleet Chrome extension.</>,
    link: "Open Fleet Chrome settings",
  };
}

export function FleetChromeIntroCard({ titleId }: FeatureCardContentProps): React.JSX.Element {
  const copy = useFleetChromeCopy();
  return (
    <>
      <div className="tfi-head">
        <span className="tfi-eyebrow">{copy.eyebrow}</span>
        <span className="tfi-chip">{copy.chrome.name}</span>
      </div>
      <h2 id={titleId} className="tfi-title">{copy.title}</h2>
      <div className="tfi-stage fleet-chrome-intro">
        {(["chrome", "browser"] as const).map((tool) => (
          <div key={tool}>
            <ComposerRefIcon name={tool} />
            <strong>{copy[tool].name}</strong>
            <span>{copy[tool].detail}</span>
          </div>
        ))}
      </div>
      <p className="tfi-body">
        {copy.group}<br />
        {copy.setup}
      </p>
    </>
  );
}

export function FleetChromeIntroLink({ onLeave }: FeatureCardLinkProps): React.JSX.Element | null {
  const copy = useFleetChromeCopy();
  const capability = useNativeBrowserSettingsCapability();
  const { state } = useGlobalSettingsStore();
  const engine = useBrowserEngine();
  if (!browserSettingsSectionVisible({ ...capability, state, engine })) return null;

  function openSettings(): void {
    onLeave();
    openFleetChromeSettings(null);
  }
  return (
    <button type="button" className="tfi-link" onClick={openSettings}>
      {copy.link} <span aria-hidden="true">→</span>
    </button>
  );
}
