import { FontMenu } from "./font-menu.js";
import { fontCjkScripts } from "./cjk-coverage.js";
import { DEFAULT_FONTS, FONT_BUILT_INS, FONT_SIZE_RANGES, fontFamilyForAxis, type FontAxis, type FontAxisSettings, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import { type FontPickerInstalledFont, type FontPickerLabels } from "@fleet-console/font-picker/browser";
import "@fleet-console/font-picker/styles.css";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import { MenuCheckGlyph, FeatureErrorBoundary, SegmentedThumb } from "@fleet-console/ui/react";
import type { SettingsSectionDescriptor, SettingsSectionGroup, SettingsSectionMobile } from "../shared/types.js";
import { SettingsGroup, SettingsInputRow, SettingsItem, SettingsSegments, SettingsSlider, SettingsToggle } from "./preferences-context.js";
import { AVATAR_FUZZ_STEP, DEFAULT_AVATAR_FUZZ, MAX_AVATAR_FUZZ, MIN_AVATAR_FUZZ } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { MongleAvatar } from "../../character/portrait/mongle-avatar.js";
import { setAvatarFuzzPreview } from "../../character/portrait/mongle-renderer.js";
import { useMobileSettingsHost } from "./mobile-host.js";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { RemoteAccessSection } from "../../remote-access/client/settings-section.js";
export { RemoteAccessSection } from "../../remote-access/client/settings-section.js";

import { BackendApiSection } from "../../../core/client/src/chrome/components/backend-api-section.js";
import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { renderMessage, useT, useConsoleLocale, type CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import { getT as getBrowserT } from "../../browser/client/i18n.js";
import type { BrowserEngineState } from "../../browser/client/browser-engine.js";
import { FleetChromeCard } from "../../browser/client/fleet-chrome-card.js";
import { PasswordManagerCard } from "../../browser/client/password-manager.js";
import { saveSuggestionSettings, useSuggestionSettings } from "../../browser/client/suggestion-settings.js";
import { setActiveTheme } from "../../../core/client/src/integration/store.js";
import { type GlobalSettingsState, type ThemeId } from "../../../core/client/src/integration/types.js";
import {
  loadDeviceFontsFromSlot,
  resolveDeviceFontsUi,
  useDeviceFonts,
  useDeviceFontsAvailability,
  usePageVisible,
} from "./device-fonts.js";
import { persistDisplayLanguage } from "./appearance-preferences.js";
import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { useOptionalScreenSlots, useOptionalScreenStorage, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import type { KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import { getFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { ComputerUseRow } from "./computer-use-row.js";
import { isSavingGlobalSettingsField, setGlobalSettingsField, type GlobalSettingsField, type GlobalSettingsStoreState } from "./global-settings-store.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { ShortcutsCard } from "./shortcuts-section.js";
import { pluginSettingsSectionId } from "./settings-entry.js";
import { useSettingsRevealKey } from "./settings-search-index.js";

interface LanguageOption {
  readonly id: GlobalSettingsState["language"];
  readonly label: string;
}

interface ThemeOption {
  readonly id: ThemeId;
  readonly label: string;
  readonly swatch: readonly [string, string, string];
}

interface PortModeOption {
  readonly id: GlobalSettingsState["consolePortMode"];
  readonly label: string;
}

// 보관함의 공급자 목록은 설정 등록부가 아니라 해당 탭을 열 때 불러온다.
const ArchiveSettingsSection = lazy(() => import("../../../core/client/src/integration/archive-settings-section.js"));

export type CoreSettingsSectionId = "appearance" | "language" | "shortcuts" | "connectivity" | "browser" | "computer-use" | "advanced" | "experiments" | "archive";
type PluginSettingsSectionId = `${string}:${string}`;
export type SettingsSectionId = CoreSettingsSectionId | PluginSettingsSectionId;

/**
 * 옛 주소는 계속 열려야 한다. 섹션을 일 기준으로 다시 묶으면서 id가 움직였고, 사람들의
 * 북마크와 이전 릴리스가 만든 링크는 옛 id를 그대로 들고 온다 — 여기서 새 자리로 넘긴다.
 */
const LEGACY_SECTION_IDS: Readonly<Record<string, CoreSettingsSectionId>> = {
  general: "appearance",
  console: "language",
  "remote-access": "connectivity",
  "backend-api": "advanced",
};

/**
 * 주소에 적힌 섹션을 이 빌드가 아는 섹션으로 옮긴다. 데스크톱과 폰이 같은 `/settings` 주소를
 * 공유하므로 판정도 하나여야 한다 — 한쪽만 아는 id가 생기면 데스크톱이 만든 링크가 폰에서
 * 쿼리째 지워지고, 창을 좁히는 것만으로 열려 있던 섹션이 사라진다.
 *
 * 닿지 못한 id는 `null`로 돌려준다. 무엇으로 대신할지는 레이아웃마다 다르기 때문이다 —
 * 데스크톱은 목록 옆에 언제나 섹션 하나가 서 있어야 하고, 폰에는 돌아갈 목록 화면이 따로 있다.
 * 여기서 한쪽 기본값을 심으면 사라진 플러그인을 가리키던 오래된 링크가 폰에서 목록 대신
 * 엉뚱한 설정을 연다.
 */
export function resolveSettingsSectionId(requested: string | null, available: ReadonlySet<string>): SettingsSectionId | null {
  const migrated = requested !== null && requested in LEGACY_SECTION_IDS ? LEGACY_SECTION_IDS[requested] : requested;
  if (migrated === null || migrated === undefined) return null;
  return available.has(migrated) ? migrated as SettingsSectionId : null;
}

export interface SettingsSectionNavItem {
  readonly id: CoreSettingsSectionId;
  readonly group: SettingsSectionGroup;
  readonly label: string;
  /** 검색이 이 섹션에 닿는 말. 제목에 없는 이름으로도 찾을 수 있어야 한다. */
  readonly entries: readonly string[];
  /** 칩 옆 '?'가 여는 설명. 카드 본문에는 되풀이하지 않는다. */
  readonly help?: string;
  /**
   * 자기 칩 없이 다른 섹션의 페이지 안에 카드로 서는 섹션. id는 주소·확대 표면·팔레트 링크를 위해
   * 살아 있되, 칩 줄에는 나타나지 않고 검색은 품는 섹션으로 데려간다.
   */
  readonly embeddedIn?: CoreSettingsSectionId;
}

export interface PluginSettingsNavItem {
  readonly id: PluginSettingsSectionId;
  readonly group: SettingsSectionGroup;
  readonly pluginId: string | null;
  readonly pluginLabel: string;
  readonly sectionTitle: string;
  readonly entries: readonly string[];
  readonly render?: () => ReactNode;
  readonly mobile?: SettingsSectionMobile;
}

export const SETTINGS_GROUP_ORDER: readonly SettingsSectionGroup[] = ["setup", "work", "machine", "experiments"];

export const SETTINGS_GROUP_LABEL_KEYS: Readonly<Record<SettingsSectionGroup, CoreMessageKey>> = {
  setup: "settings.group.setup",
  work: "settings.group.work",
  machine: "settings.group.machine",
  experiments: "settings.group.experiments",
};

type T = Translate<CoreMessageKey>;

// 테마는 다크와 라이트 둘뿐이다. 카드의 3톤 스와치는 그 테마의 ground/brass/aurora 시그니처를 미리 보여 준다
// (콘텐츠 색이라 역할색 규칙과 무관). 데스크톱 대화 중심 화면의 다크는 「대화 다크」 한 벌(theme.css)이라
// 그 화면에서는 다크 스와치도 그 값을 보여 준다.
function buildThemeOptions(t: T, desktop: boolean): readonly ThemeOption[] {
  return [
    { id: "dark", label: t("settings.theme.group.dark"), swatch: desktop ? ["oklch(12.9% 0 0)", "oklch(26.9% 0 0)", "oklch(77% 0.085 64)"] : ["oklch(16.5% 0.016 245)", "oklch(80% 0.085 78)", "oklch(77% 0.085 200)"] },
    { id: "light", label: t("settings.theme.group.light"), swatch: ["oklch(99.1% 0 0)", "oklch(56% 0.125 82)", "oklch(50% 0.1 210)"] },
  ];
}

function buildPortModes(t: T): readonly PortModeOption[] {
  return [
    { id: "dynamic", label: t("settings.port.dynamic") },
    { id: "static", label: t("settings.port.static") },
  ];
}

function buildLanguages(t: T): readonly LanguageOption[] {
  return [
    { id: "auto", label: t("settings.language.auto") },
    { id: "en", label: t("settings.language.en") },
    { id: "ko", label: t("settings.language.ko") },
  ];
}

/**
 * 원격 접속에는 remoteAccess가 실리지 않는다. 그 부재를 그대로 읽어 섹션을 세우지 않는다 —
 * 비활성 항목으로 남겨 두면 손님이 열어 보고 빈 카드를 만나고, 그 카드가 다루는 값은
 * 애초에 이 자리에서 볼 것이 아니다. 원격이 없으면 Connectivity는 콘솔 포트만 담는다.
 */
export interface NativeBrowserSettingsCapability {
  readonly hasNativePages: boolean;
  readonly managedTarget: boolean;
}

const NOOP_UNSUBSCRIBE = () => undefined;
const EMPTY_MANAGED_TARGETS: readonly string[] = [];

/** 현재 슬롯(`pages`, `shell.managed`)과 함대의 대표로부터 네이티브 브라우저 설정 노출 자격을 읽는다. */
export function readNativeBrowserSettingsCapability(): NativeBrowserSettingsCapability {
  const slots = getScreenSlots();
  const hasNativePages = slots?.pages != null;
  const managed = slots?.shell.managed ?? null;
  const serverId = getFleetLead()?.id ?? null;
  const managedTarget = managed !== null && serverId !== null && managed.targets.get().includes(serverId);
  return { hasNativePages, managedTarget };
}

export function useNativeBrowserSettingsCapability(): NativeBrowserSettingsCapability {
  const slots = useOptionalScreenSlots();
  const managed = slots?.shell.managed ?? null;
  const serverId = useMachine()?.id ?? null;
  const targets = useSyncExternalStore(
    useCallback(
      (listener: () => void) => (managed === null ? NOOP_UNSUBSCRIBE : managed.targets.subscribe(listener)),
      [managed],
    ),
    useCallback(
      () => (managed === null ? EMPTY_MANAGED_TARGETS : managed.targets.get()),
      [managed],
    ),
    () => EMPTY_MANAGED_TARGETS,
  );
  return {
    hasNativePages: slots?.pages != null,
    managedTarget: managed !== null && serverId !== null && targets.includes(serverId),
  };
}

/**
 * 설정 '브라우저'를 목록·검색에 올릴지.
 * 엔진을 아직 모르면 자리(`pages !== null`·관리 대상)와 원격 접속 유무만 본다 — 관리 Desktop 이 엔진 답을 기다리다 항목이 깜빡이지 않게.
 * 웹·원격·비관리 창은 숨긴다.
 */
export function browserSettingsSectionVisible(input: {
  readonly hasNativePages: boolean;
  readonly managedTarget?: boolean;
  readonly state: GlobalSettingsState | null;
  readonly engine: BrowserEngineState;
}): boolean {
  if (!input.hasNativePages || input.managedTarget === false) return false;
  if (input.engine === null) return input.state?.remoteAccess !== undefined;
  if (input.state !== null && input.state.remoteAccess === undefined) return false;
  return input.engine.surfaceMode === "native" && input.engine.executionHost.status !== "unmanaged";
}

export function buildCoreSettingsSections(
  t: T,
  state: GlobalSettingsState | null,
  browserVisible = false,
  pluginSections: readonly PluginSettingsNavItem[] = [],
): readonly SettingsSectionNavItem[] {
  const experiments = pluginSections.filter((section) => section.group === "experiments");
  const remoteAvailable = state === null || state.remoteAccess !== undefined;
  return [
    {
      id: "appearance",
      group: "setup",
      label: t("settings.core.appearance.label"),
      entries: [t("settings.theme.title"), t("settings.theme.label"), t("settings.sidebar.title"), t("settings.sidebar.hideCommanders"), t("settings.avatar.title"), t("settings.avatar.fuzz"), t("settings.avatar.sidebarCommander"), t("settings.fonts.title"), t("settings.fonts.ui"), t("settings.fonts.content"), t("settings.fonts.code"), t("settings.fonts.advanced"), t("settings.motion.title"), t("settings.motion.stillOnBattery"), t("settings.motion.taskforceBubbleColor"), t("settings.core.appearance.keywords")],
    },
    {
      id: "language",
      group: "setup",
      // 표시 언어는 자기 칩을 갖지 않고 겉모습 페이지의 첫 카드로 선다 — 언어도 콘솔이 어떻게
      // 보이는가의 일부이고, 한 행짜리 칩은 목록만 길게 했다. 검색과 옛 주소는 겉모습으로 착지한다.
      embeddedIn: "appearance",
      label: t("settings.core.language.label"),
      entries: [t("settings.language.title"), t("settings.language.label"), t("settings.core.language.keywords")],
    },
    {
      id: "shortcuts",
      group: "setup",
      label: t("settings.core.shortcuts.label"),
      help: t("settings.shortcuts.help"),
      entries: [
        t("settings.shortcuts.title"),
        t("settings.shortcuts.groupCompanion"),
        t("settings.shortcuts.groupDesktopAdmiral"),
        t("settings.desktopCompanion.shortcutTitle"),
        t("settings.desktopCompanion.title"),
        "Desktop Companion",
        "데스크톱 컴패니언",
        t("settings.core.shortcuts.keywords"),
      ],
    },
    {
      // 원격 접속은 실험 기능에서 승격되어 자기 범주로 선다(기기 묶음, 고급 앞). 원격이 실리지 않은 콘솔(원격 세션)에는
      // 포트만 남으므로 그때의 이름은 「연결」이다.
      id: "connectivity",
      group: "machine",
      label: remoteAvailable ? t("settings.remote.title") : t("settings.core.connectivity.label"),
      entries: [
        t("settings.port.title"),
        t("settings.port.label"),
        ...(remoteAvailable ? [t("settings.remote.title"), t("settings.core.connectivity.remoteKeywords")] : []),
        t("settings.core.connectivity.keywords"),
      ],
    },
    ...(browserVisible ? [{
      id: "browser" as const,
      group: "machine" as const,
      label: t("settings.core.browser.label"),
      entries: [t("settings.core.browser.keywords"), "비밀번호", "자동완성", "검색어 제안", "Google", "Fleet Browser", "Fleet Chrome", "플릿 크롬", "Chrome", "크롬", "확장", "재연결", "extension", "reconnect", "password", "autofill"],
    }] : []),
    {
      id: "computer-use",
      group: "machine",
      label: t("settings.computerUse.title"),
      entries: [t("settings.computerUse.remotePreview"), t("settings.core.computerUse.keywords"), "Computer Use", "컴퓨터 사용"],
    },
    {
      id: "advanced",
      group: "machine",
      label: t("settings.core.advanced.label"),
      entries: [t("settings.core.backendApi.label"), t("settings.core.advanced.keywords")],
    },
    { id: "archive", group: "machine", label: t("archive.title"), entries: [t("archive.search")] },
    ...(experiments.length ? [{
      id: "experiments" as const,
      group: "experiments" as const,
      label: t("settings.core.experiments.label"),
      help: t("settings.experiments.intro"),
      entries: [
        t("settings.core.experiments.keywords"),
        ...experiments.flatMap((section) => [section.sectionTitle, section.pluginLabel, ...section.entries]),
      ],
    }] : []),
  ];
}

function BrowserSuggestionsCard() {
  const t = getBrowserT(useConsoleLocale());
  const machine = useMachine();
  const { settings, saving, failed } = useSuggestionSettings();
  return (
    <SettingsGroup title={t("terminal.browser.title")} ariaLabel={t("terminal.browser.title")}>
      <SettingsItem itemId="browser-suggestions" label={t("terminal.browser.suggestions.title")} hint={t("terminal.browser.suggestions.disclosure")}>
        <SettingsToggle checked={settings?.enabled === true} disabled={settings === null} busy={saving} ariaLabel={t("terminal.browser.suggestions.title")} onChange={(enabled) => { void saveSuggestionSettings(machine, enabled); }} />
      </SettingsItem>
      {failed ? <p role="alert">{t("terminal.browser.suggestions.settingsFailed")}</p> : null}
    </SettingsGroup>
  );
}

const MIN_CONSOLE_STATIC_PORT = 1024;
const MAX_CONSOLE_STATIC_PORT = 65535;

// 플러그인 render()를 경계 자손의 렌더 단계에서 호출해야 동기 throw가 FeatureErrorBoundary에 잡힌다.
export function PluginSettingsSectionBody({ render }: { readonly render: () => ReactNode }) {
  return <>{render()}</>;
}

export function isDisplaySettingsSection(sectionId: SettingsSectionId): boolean {
  return sectionId === "appearance" || sectionId === "language" || sectionId === "shortcuts";
}

export function renderSettingsSection(
  sectionId: SettingsSectionId,
  state: GlobalSettingsState | null,
  saving: ReadonlySet<GlobalSettingsField>,
  pluginSections: readonly PluginSettingsNavItem[],
  t: T,
  display?: Pick<GlobalSettingsStoreState, "state" | "savingFields">,
) {
  const displayState = display ? display.state : state;
  const displaySaving = display ? display.savingFields : saving;
  if (sectionId.includes(":")) {
    const pluginSection = pluginSections.find((section) => section.id === sectionId);
    return pluginSection?.render ? (
      <FeatureErrorBoundary fallback={<div className="fc-plugin-error">{t("settings.pluginFailed")}</div>}>
        <PluginSettingsSectionBody render={pluginSection.render} />
      </FeatureErrorBoundary>
    ) : <p className="global-settings-help">{t("settings.pluginUnavailable")}</p>;
  }
  switch (sectionId) {
    case "archive":
      return <Suspense fallback={<p role="status">{t("archive.loading")}</p>}><ArchiveSettingsSection /></Suspense>;
    case "appearance":
      return (
        <>
          {displayState === null ? null : <LanguageCard state={displayState} saving={displaySaving.has("language")} />}
          <ThemeCard state={displayState} saving={displaySaving} />
          <SidebarCard state={displayState} saving={displaySaving} />
          <AvatarCard state={displayState} saving={displaySaving} />
          <TypographyCard state={displayState} saving={displaySaving.has("fonts")} />
        </>
      );
    // 언어는 겉모습에 품겨 있다 — 주소로 직접 들어온 옛 링크만 이 가지를 탄다.
    case "language":
      if (displayState === null) return <p className="global-settings-help">{t("settings.general.loading")}</p>;
      return <LanguageCard state={displayState} saving={displaySaving.has("language")} />;
    case "connectivity":
      if (state === null) return <p className="global-settings-help">{t("settings.general.loading")}</p>;
      return (
        <>
          {/* 목록에서 뺀 것과 별개로 경로도 막는다 — 주소로 직접 들어오는 길이 남으면 숨긴 것이 아니다. */}
          {state.remoteAccess === undefined ? null : <RemoteAccessSection remote={state.remoteAccess} saving={saving.has("remoteAccess")} />}
          <ConsolePortCard state={state} saving={saving.has("consolePortMode") || saving.has("consoleStaticPort")} />
        </>
      );
    case "shortcuts":
      return <ShortcutsCard state={displayState} saving={displaySaving.has("shortcuts")} />;
    case "browser":
      return <><BrowserSuggestionsCard /><FleetChromeCard /><PasswordManagerCard /></>;
    case "computer-use":
      if (state === null) return <p className="global-settings-help">{t("settings.general.loading")}</p>;
      return <ComputerUseSection state={state} saving={saving.has("experiments")} />;
    case "advanced":
      return <BackendApiSection />;
    case "experiments":
      return renderEmbeddedPluginSections(pluginSections, t);
  }
}

function ComputerUseSection({ state: { experiments }, saving }: { readonly state: GlobalSettingsState; readonly saving: boolean }) {
  const t = useT();
  const machine = useMachine();
  return (
    <SettingsGroup ariaLabel={t("settings.computerUse.title")}>
      <ComputerUseRow
        enabled={experiments.computerUse}
        saving={saving}
        onChange={(computerUse) => void setGlobalSettingsField("experiments", { ...experiments, computerUse }, machine)}
        remotePreview={experiments.computerUseRemotePreview}
        onRemotePreviewChange={(computerUseRemotePreview) => void setGlobalSettingsField("experiments", { ...experiments, computerUseRemotePreview }, machine)}
      />
    </SettingsGroup>
  );
}

/**
 * 실험 그룹의 플러그인 섹션은 자기 칩이 없고 여기 카드로 선다. 각 섹션은 자기 경계 안에서 렌더된다 —
 * 한 플러그인 카드의 실패가 다른 카드까지 지우지 않는다.
 */
export function renderEmbeddedPluginSections(pluginSections: readonly PluginSettingsNavItem[], t: T): ReactNode {
  return pluginSections
    .filter((section) => section.group === "experiments")
    .map((section) => (
      <FeatureErrorBoundary key={section.id} fallback={<div className="fc-plugin-error">{t("settings.pluginFailed")}</div>}>
        {section.render ? <PluginSettingsSectionBody render={section.render} /> : <p className="global-settings-help">{t("settings.pluginUnavailable")}</p>}
      </FeatureErrorBoundary>
    ));
}

export function collectPluginSettingsSections(
  plugins: readonly { readonly id: string | null; readonly settingsSections?: readonly SettingsSectionDescriptor[] }[],
  locale: ConsoleLocale,
  t: T,
  layout: "desktop" | "mobile" = "desktop",
): readonly PluginSettingsNavItem[] {
  return plugins.flatMap((plugin) =>
    // 폰에서만 서는 섹션(`mobile.only`)은 데스크톱 목록·검색에 올리지 않는다.
    (plugin.settingsSections ?? []).filter((section) => layout === "mobile" || section.mobile?.only !== true).map((section) => ({
      id: pluginSettingsSectionId(plugin.id, section.id),
      // 플러그인 설정은 대부분 작업 도구의 동작이다. 다른 자리가 필요하면 섹션이 직접 말한다.
      group: section.group ?? "work" as const,
      pluginId: plugin.id,
      pluginLabel: formatPluginLabel(plugin.id, t),
      sectionTitle: resolveLocalizedText(section.title, locale),
      entries: (section.keywords ?? []).map((keyword) => resolveLocalizedText(keyword, locale)),
      render: section.render,
      ...(section.mobile === undefined ? {} : { mobile: section.mobile }),
    })),
  );
}

function formatPluginLabel(pluginId: string | null, t: T): string {
  if (pluginId === null) return t("settings.plugin.execution");
  return pluginId.split(/[-_]/g).filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ") || pluginId;
}

/**
 * 테마를 즉시 전환하고 설정에 저장한다. 저장 중복은 막고, 실패하면 직전 테마로 되돌린다.
 * 모달 헤더의 인플레이스 전환기와 모양 섹션의 테마 카드가 같은 계약을 공유해 양방향 동기화된다.
 */
export function selectConsoleTheme(nextTheme: ThemeId, currentTheme: ThemeId): void {
  if (nextTheme === currentTheme || isSavingGlobalSettingsField("theme")) return;
  setActiveTheme(nextTheme);
  void setGlobalSettingsField("theme", nextTheme).then((saved) => {
    if (!saved) setActiveTheme(currentTheme);
  });
}

export function ThemeCard({
  state,
  saving,
}: {
  readonly state: GlobalSettingsState | null;
  readonly saving: ReadonlySet<GlobalSettingsField>;
}) {
  const t = useT();
  const desktop = useViewMode().effective === "desktop";
  const slots = useOptionalScreenSlots();
  const companionBehavior = useOptionalSlotValue(slots?.shell.companion?.behavior ?? null, null);
  const activeTheme = state?.theme ?? "dark";
  const activeMotion: ConsoleMotionLevel = state?.motion ?? "default";
  const motionOptions: readonly { readonly value: ConsoleMotionLevel; readonly label: string }[] = [
    { value: "light", label: t("settings.motion.light") },
    { value: "default", label: t("settings.motion.default") },
    { value: "smooth", label: t("settings.motion.smooth") },
  ];
  const themes = buildThemeOptions(t, desktop);
  const selectTheme = (theme: ThemeId) => selectConsoleTheme(theme, activeTheme);
  return (
    <section className="global-settings-card appearance-card" aria-label={t("settings.theme.aria")}>
      {/* CLI 테마 각주는 카드 전체의 이야기라 카드 제목 팁이 진다 — 행 팁은 자기 줄만 말한다. */}
      <h3 className="global-settings-card-title">
        {t("settings.theme.title")}
        <SettingsHelp title={t("settings.theme.title")}>{t("settings.theme.cliNote")}</SettingsHelp>
      </h3>
      <div className="appearance-controls">
          <div className="global-settings-row is-stack" data-settings-item="appearance-theme">
            <div className="theme-grid" role="group" aria-label={t("settings.theme.aria")}>
              {themes.map((theme) => {
                const isActive = theme.id === activeTheme;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    aria-pressed={isActive}
                    className={`theme-card ${isActive ? "is-active" : ""}`}
                    disabled={saving.has("theme") || state === null}
                    onClick={() => { if (isActive) return; selectTheme(theme.id); }}
                  >
                    <span className="theme-card-swatch" aria-hidden="true">
                      {theme.swatch.map((color) => <i key={color} style={{ background: color }} />)}
                    </span>
                    <span className="theme-card-name">
                      <span className="theme-card-label">{theme.label}</span>
                      <span className="theme-card-check" aria-hidden="true">{isActive ? <CheckIcon /> : null}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="global-settings-row" data-settings-item="appearance-motion">
            <div className="global-settings-row-text">
              <p className="global-settings-resp-title">
                {t("settings.motion.title")}
                <SettingsHelp title={t("settings.motion.title")}>{t("settings.motion.help")}</SettingsHelp>
              </p>
            </div>
            <SettingsSegments
              value={activeMotion}
              options={motionOptions}
              disabled={state === null || saving.has("motion")}
              ariaLabel={t("settings.motion.title")}
              onChange={(value) => { void setGlobalSettingsField("motion", value); }}
            />
          </div>
          {companionBehavior !== null ? (
            <div className="global-settings-row" data-settings-item="appearance-motion-battery">
              <div className="global-settings-row-text">
                <p className="global-settings-resp-title">
                  {t("settings.motion.stillOnBattery")}
                  <SettingsHelp title={t("settings.motion.stillOnBattery")}>{t("settings.motion.stillOnBatteryHelp")}</SettingsHelp>
                </p>
              </div>
              <SettingsToggle
                checked={companionBehavior.preferences.stillOnBattery}
                ariaLabel={t("settings.motion.stillOnBattery")}
                onChange={(value) => { slots?.shell.companion?.setPreferences?.({ stillOnBattery: value }); }}
              />
            </div>
          ) : null}
          <div className="global-settings-row" data-settings-item="appearance-bubble-color">
            <div className="global-settings-row-text">
              <p className="global-settings-resp-title">
                {t("settings.motion.taskforceBubbleColor")}
                <SettingsHelp title={t("settings.motion.taskforceBubbleColor")}>{t("settings.motion.taskforceBubbleColorHelp")}</SettingsHelp>
              </p>
            </div>
            <SettingsToggle checked={state?.taskforceBubbleColor === true} disabled={state === null} busy={saving.has("taskforceBubbleColor")} ariaLabel={t("settings.motion.taskforceBubbleColor")} onChange={(value) => { void setGlobalSettingsField("taskforceBubbleColor", value); }} />
          </div>
      </div>
    </section>
  );
}

export function SidebarCard({
  state,
  saving,
}: {
  readonly state: GlobalSettingsState | null;
  readonly saving: ReadonlySet<GlobalSettingsField>;
}) {
  const t = useT();
  return (
    <section className="global-settings-card appearance-card" aria-label={t("settings.sidebar.aria")}>
      <h3 className="global-settings-card-title">{t("settings.sidebar.title")}</h3>
      <div className="appearance-controls">
        <div className="global-settings-row" data-settings-item="appearance-sidebar-hide-commanders">
          <div className="global-settings-row-text">
            <p className="global-settings-resp-title">
              {t("settings.sidebar.hideCommanders")}
            </p>
          </div>
          <SettingsToggle
            checked={state?.sidebarHideCommanders === true}
            disabled={state === null}
            busy={saving.has("sidebarHideCommanders")}
            ariaLabel={t("settings.sidebar.hideCommanders")}
            testId="appearance-sidebar-hide-commanders-toggle"
            onChange={(value) => { void setGlobalSettingsField("sidebarHideCommanders", value); }}
          />
        </div>
      </div>
    </section>
  );
}

export function AvatarCard({
  state,
  saving,
}: {
  readonly state: GlobalSettingsState | null;
  readonly saving: ReadonlySet<GlobalSettingsField>;
}) {
  const t = useT();
  const storedFuzz = state?.avatarFuzz ?? DEFAULT_AVATAR_FUZZ;
  const [draftFuzz, setDraftFuzz] = useState<number | null>(null);
  const shownFuzz = draftFuzz ?? storedFuzz;

  useEffect(() => () => {
    setAvatarFuzzPreview(null);
  }, []);

  const handlePreview = (next: number) => {
    const rounded = Math.round(next * 100) / 100;
    setDraftFuzz(rounded);
    setAvatarFuzzPreview(rounded);
  };

  const handleCommit = (next: number) => {
    const rounded = Math.round(next * 100) / 100;
    setDraftFuzz(null);
    setAvatarFuzzPreview(rounded);
    void setGlobalSettingsField("avatarFuzz", rounded).finally(() => {
      setAvatarFuzzPreview(null);
    });
  };

  return (
    <section className="global-settings-card appearance-card" aria-label={t("settings.avatar.aria")}>
      <h3 className="global-settings-card-title">{t("settings.avatar.title")}</h3>
      <div className="appearance-controls">
        <div className="global-settings-row" data-settings-item="appearance-sidebar-commander-avatar">
          <div className="global-settings-row-text">
            <p className="global-settings-resp-title">
              {t("settings.avatar.sidebarCommander")}
            </p>
            <p className="global-settings-help">
              {t("settings.avatar.sidebarCommanderHelp")}
            </p>
          </div>
          <SettingsToggle
            checked={state?.sidebarCommanderAvatar !== false}
            disabled={state === null}
            busy={saving.has("sidebarCommanderAvatar")}
            ariaLabel={t("settings.avatar.sidebarCommander")}
            onChange={(value) => { void setGlobalSettingsField("sidebarCommanderAvatar", value); }}
          />
        </div>
        <div className="global-settings-row" data-settings-item="appearance-avatar-fuzz">
          <div className="global-settings-row-text">
            <p className="global-settings-resp-title">
              {t("settings.avatar.fuzz")}
              <SettingsHelp title={t("settings.avatar.fuzz")}>{t("settings.avatar.fuzzHelp")}</SettingsHelp>
            </p>
          </div>
          <SettingsSlider
            value={shownFuzz}
            min={MIN_AVATAR_FUZZ}
            max={MAX_AVATAR_FUZZ}
            step={AVATAR_FUZZ_STEP}
            disabled={state === null || saving.has("avatarFuzz")}
            label={t("settings.avatar.fuzz")}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={DEFAULT_AVATAR_FUZZ}
            resetLabel={t("settings.slider.reset")}
            onPreview={handlePreview}
            onCommit={handleCommit}
          />
        </div>
        <div className="settings-avatar-preview" aria-hidden="true">
          <MongleAvatar base={1} role="commodore" state="idle" size={48} label="" decorative />
          <MongleAvatar base={6} role="member" state="idle" size={48} label="" decorative />
          <MongleAvatar base={16} role="commodore" state="idle" size={48} label="" decorative />
          <MongleAvatar base={17} role="commodore" state="idle" size={48} label="" decorative />
        </div>
      </div>
    </section>
  );
}


export function TypographyCard({ state, saving }: { readonly state: GlobalSettingsState | null; readonly saving: boolean }) {
  const t = useT();
  const fonts = state?.fonts ?? DEFAULT_FONTS;
  const [advanced, setAdvanced] = useState(false);
  useSettingsRevealKey("cjk-fonts", () => setAdvanced(true));
  const card = useRef<HTMLElement>(null);
  const [cjkFonts, setCjkFonts] = useState<readonly FontPickerInstalledFont[]>([]);
  const [scanning, setScanning] = useState(false);
  const fontsSlot = useOptionalScreenSlots()?.fonts ?? null;
  const deviceFonts = useDeviceFonts();
  const deviceAvailability = useDeviceFontsAvailability(fontsSlot);
  const pageVisible = usePageVisible();
  const deviceLoaded = deviceFonts.status === "loaded";
  const autoAttemptedForGrantRef = useRef(false);
  // 이미 허용(`granted`)된 기기라면 단추 없이 보이는 화면에서 자동으로 불러온다.
  // 이전 `prompt` 닫힘(`declined`) 뒤 `granted`로 바뀐 경우도 되살리며, `failed`나 같은 `granted` 안에서의 `null` 반환은 되풀이하지 않는다.
  useEffect(() => {
    if (deviceAvailability !== "granted") {
      autoAttemptedForGrantRef.current = false;
      return;
    }
    if (
      fontsSlot !== null
      && pageVisible
      && !autoAttemptedForGrantRef.current
      && (deviceFonts.status === "idle" || deviceFonts.status === "declined")
    ) {
      autoAttemptedForGrantRef.current = true;
      void loadDeviceFontsFromSlot(fontsSlot);
    }
  }, [fontsSlot, pageVisible, deviceAvailability, deviceFonts.status]);
  // 계약 6.5: 화면은 로컬·원격 어느 서버에도 시스템 글꼴(`/api/v1/system-fonts`)을 묻지 않는다.
  // 오직 이 기기의 `FontSlot.listDeviceFonts()` 목록과 번들 글꼴, 로컬 캔버스 CJK 스캔만 사용한다.
  const pickerFonts = useMemo<readonly (FontPickerInstalledFont & { readonly uiSuitable: boolean })[]>(
    () => (deviceFonts.status === "loaded"
      ? deviceFonts.fonts.map((font) => ({ ...font, available: true }))
      : []),
    [deviceFonts],
  );
  useEffect(() => {
    if (!advanced) return;
    let cancelled = false;
    setScanning(true);
    void (async () => {
      const candidates: FontPickerInstalledFont[] = [];
      for (let index = 0; index < pickerFonts.length; index += 24) {
        if (cancelled) return;
        for (const font of pickerFonts.slice(index, index + 24)) {
          if ((await fontCjkScripts(font.family)).length) candidates.push({ ...font, available: true });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (!cancelled) { setCjkFonts(candidates); setScanning(false); }
    })();
    return () => { cancelled = true; };
  }, [advanced, pickerFonts]);
  // 저장된 서체가 축 목록에서 빠져도(예: 등폭 서체를 UI 축에 저장) 이 기기의 목록이 있으면 그것으로 답한다.
  // 목록에서 찾으면 있는 것이고, 못 찾았다고 없는 것은 아니다(이름 체계가 다를 수 있다) — 그때는 폭 탐침에 맡긴다.
  const deviceFontAvailable = (family: string): true | undefined => deviceFonts.status === "loaded" && deviceFonts.fonts.some((font) => font.family.toLocaleLowerCase() === family.toLocaleLowerCase()) ? true : undefined;
  const deviceUi = fontsSlot === null
    ? { button: false, note: null as "denied" | "failed" | null }
    : resolveDeviceFontsUi(deviceAvailability, deviceFonts.status);
  const canLoadDeviceFonts = deviceUi.button;
  const deviceFontsBusy = deviceFonts.status === "loading";
  const deviceFontsAction = <div key="device" className="settings-device-fonts">
      <button type="button" className="settings-device-fonts-button" aria-disabled={deviceFontsBusy || undefined} onClick={(event) => {
        if (deviceFontsBusy || fontsSlot === null) return;
        // 목록이 바뀌면 이 버튼은 사라진다. 포커스가 문서로 빠지지 않게 검색 칸으로 돌려놓는다.
        const search = event.currentTarget.closest(".fc-font-browser")?.querySelector<HTMLInputElement>("input[type=search]");
        void loadDeviceFontsFromSlot(fontsSlot).then(() => search?.focus());
      }}>{t(deviceFonts.status === "loading" ? "settings.typography.picker.deviceFontsLoading" : "settings.typography.picker.loadDeviceFonts")}</button>
      <p className="settings-font-note">{t("settings.typography.picker.deviceFontsPrivacy")}</p>
    </div>;
  const pickerFooter = (): ReactNode => {
    const notes = [
      canLoadDeviceFonts ? deviceFontsAction : null,
      deviceUi.note === "denied" ? <p key="denied" className="settings-font-note" role="status">{t("settings.typography.picker.deviceFontsDenied")}</p> : null,
      deviceUi.note === "failed" ? <p key="failed" className="settings-font-note" role="status">{t("settings.typography.picker.deviceFontsFailed")}</p> : null,
    ].filter(Boolean);
    return notes.length ? notes : null;
  };
  const pickerLabels: FontPickerLabels = {
    browserAria: t("settings.typography.picker.browserAria"),
    searchLabel: t("settings.typography.picker.searchLabel"),
    searchPlaceholder: t("settings.typography.picker.searchPlaceholder"),
    loading: t("settings.typography.picker.loading"),
    choicesAria: t("settings.typography.picker.choicesAria"),
    builtInGroup: t("settings.typography.picker.builtInGroup"),
    installedGroup: t(deviceLoaded ? "settings.typography.picker.deviceGroup" : "settings.typography.picker.installedGroup"),
    missingGroup: t("settings.typography.picker.missingGroup"),
    missingGroupNote: t(deviceLoaded ? "settings.typography.picker.hostOnlyNote" : "settings.typography.picker.missingGroupNote"),
    missingSummary: (count) => t(`settings.typography.picker.${deviceLoaded ? "hostOnlySummary" : "missingSummary"}_${count === 1 ? "one" : "other"}`, { count }),
    noMatch: t("settings.typography.picker.noMatch"),
    preview: t("settings.typography.picker.preview"),
    available: t("settings.typography.picker.available"),
    unavailable: t("settings.typography.picker.unavailable"),
    fontSizeAria: t("settings.typography.picker.fontSizeAria"),
    decreaseSizeAria: t("settings.typography.picker.decreaseSizeAria"),
    sizeValueAria: t("settings.typography.picker.sizeValueAria"),
    increaseSizeAria: t("settings.typography.picker.increaseSizeAria"),
    sizeSliderAria: t("settings.typography.picker.sizeSliderAria"),
    monospace: t("settings.typography.picker.monospace"),
    systemFont: t("settings.typography.picker.systemFont"),
    savedSystemFont: t("settings.typography.picker.savedSystemFont"),
  };
  const save = (next: ConsoleFontSettings) => { void setGlobalSettingsField("fonts", next); };
  // 로딩 전(!state)만 native disabled다. 저장 중은 aria-disabled로 막는다 — 키보드로 막 누른 컨트롤에서 포커스가 문서로 빠지지 않게.
  const unavailable = !state;
  const labelFor = (selection: FontAxisSettings["font"]) => selection.source === "inherit" ? t("settings.fonts.inherit") : selection.source === "system" ? selection.familyName : FONT_BUILT_INS[selection.id].label;
  const axisRow = (axis: FontAxis) => {
    const value = fonts[axis];
    const range = FONT_SIZE_RANGES[axis];
    const axisFonts = pickerFonts.filter((font) => axis === "code" ? font.monospace : font.uiSuitable);
    const label = t(`settings.fonts.${axis}`);
    const setAxis = (next: typeof value) => save({ ...fonts, [axis]: next });
    const selected = value.font.source === "inherit" ? { source: "builtin" as const, id: "inherit" } : value.font;
    const choices: { id: string; label: string; family: string }[] = Object.entries(FONT_BUILT_INS).filter(([id]) => axis === "code" ? id !== "manrope" : id !== "cascadia" && id !== "fira-code").map(([id, font]) => ({ id, label: font.label, family: font.family }));
    if (axis === "content") choices.unshift({ id: "inherit", label: t("settings.fonts.inherit"), family: fontFamilyForAxis(fonts, "ui") });
    return <div key={axis} className="global-settings-row settings-font-row" data-font-axis={axis} data-settings-item={`appearance-font-${axis}`}>
      <div className="global-settings-row-text"><p className="global-settings-resp-title">{label}</p><p className="global-settings-help">{t(`settings.fonts.${axis}Hint`)}</p></div>
      <div className="settings-font-controls">
        <FontMenu label={label} selectedLabel={labelFor(value.font)} builtIns={choices} installedFonts={axisFonts} selected={selected}
          selectedSystemFont={value.font.source === "system" ? value.font.familyName : null}
          selectedSystemFontAvailable={value.font.source === "system" ? deviceFontAvailable(value.font.familyName) : undefined}
          fallbackStack={fontFamilyForAxis(fonts, axis)} previewText={t("settings.typography.preview")} loading={deviceFontsBusy} error={null} disabled={unavailable} busy={saving}
        labels={pickerLabels} footer={pickerFooter()}
          onSelectionChange={(selection) => setAxis({ ...value, font: selection.source === "builtin" && selection.id === "inherit" ? { source: "inherit" } : selection as FontAxisSettings["font"] })}
        />
        <div className="settings-font-size" role="group" aria-label={t("settings.fonts.sizeAria", { axis: label })}>
          <button type="button" disabled={unavailable || value.size <= range.min} aria-disabled={saving || undefined} aria-label={t("settings.slider.decrease", { title: label })} onClick={() => { if (!saving) setAxis({ ...value, size: value.size - 1 }); }}>−</button>
          <output>{value.size}px</output>
          <button type="button" disabled={unavailable || value.size >= range.max} aria-disabled={saving || undefined} aria-label={t("settings.slider.increase", { title: label })} onClick={() => { if (!saving) setAxis({ ...value, size: value.size + 1 }); }}>+</button>
        </div>
      </div>
    </div>;
  };
  // 초기화 버튼은 값이 기본값이 되는 즉시 사라진다. 포커스가 문서로 빠지지 않게 먼저 바로 다음 컨트롤인
  // UI 글꼴 선택기로 옮긴다 — 저장 중에도 포커스를 받고, 실패로 되돌려져도 그대로 남아 있다.
  const resetFonts = () => {
    card.current?.querySelector<HTMLElement>('[data-font-axis="ui"] .settings-font-trigger')?.focus();
    save(DEFAULT_FONTS);
  };
  return <section ref={card} className="global-settings-card settings-font-group" aria-label={t("settings.fonts.title")}>
    <h3 className="global-settings-card-title">{t("settings.fonts.title")}{JSON.stringify(fonts) !== JSON.stringify(DEFAULT_FONTS) ? <button type="button" className="settings-group-reset" disabled={unavailable || saving} onClick={resetFonts}>{t("settings.fonts.reset")}</button> : null}</h3>
    <div className="settings-group-surface">
      {(["ui", "content", "code"] as const).map(axisRow)}
      <div className="settings-font-preview" aria-label={t("settings.typography.picker.preview")}>
        <div><span>{t("settings.fonts.ui")}</span><p style={{ fontFamily: fontFamilyForAxis(fonts, "ui"), fontSize: fonts.ui.size }}>{t("settings.fonts.uiPreview")}</p></div>
        <div><span>{t("settings.fonts.content")}</span><p style={{ fontFamily: fontFamilyForAxis(fonts, "content"), fontSize: fonts.content.size }}>{t("settings.typography.preview")}</p></div>
        <div><span>{t("settings.fonts.code")}</span><p style={{ fontFamily: fontFamilyForAxis(fonts, "code"), fontSize: fonts.code.size }}>const fleet = "ready";<br />{t("settings.fonts.codePreview")}</p></div>
      </div>
      <details className="settings-font-advanced" data-settings-item="appearance-font-cjk" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
        <summary>{t("settings.fonts.advanced")}</summary>
        {(["ui", "content", "code"] as const).map((axis) => <div className="global-settings-row" key={axis}>
          <div className="global-settings-row-text"><p className="global-settings-resp-title">{t("settings.fonts.cjkAxis", { axis: t(`settings.fonts.${axis}`) })}</p></div>
          <div className="settings-font-controls">
            <FontMenu label={t("settings.fonts.cjkAxis", { axis: t(`settings.fonts.${axis}`) })} selectedLabel={fonts[axis].cjk || t("settings.fonts.automatic")} selected={fonts[axis].cjk ? { source: "system", familyName: fonts[axis].cjk } : { source: "builtin", id: "auto" }}
              selectedSystemFontAvailable={fonts[axis].cjk ? deviceFontAvailable(fonts[axis].cjk) : undefined}
              builtIns={[{ id: "auto", label: t("settings.fonts.automatic"), family: fontFamilyForAxis({ ...fonts, [axis]: { ...fonts[axis], cjk: "" } }, axis) }]}
              installedFonts={cjkFonts} fallbackStack={fontFamilyForAxis(fonts, axis)} previewText={t("settings.typography.preview")} loading={deviceFontsBusy || scanning} error={null} disabled={unavailable} busy={saving}
              labels={pickerLabels}
              onSelectionChange={(selection) => save({ ...fonts, [axis]: { ...fonts[axis], cjk: selection.source === "system" ? selection.familyName : "" } })} />
          </div>
        </div>)}
      </details>
    </div>
  </section>;
}

/**
 * 언어와 콘솔 포트는 성격이 다르다. 언어는 누르는 즉시 화면 전체가 다시 칠해지고, 포트는
 * 콘솔이 다시 시작할 때 적용된다. 예전에는 둘이 한 카드에 묶여 "새로 시작한 세션에 적용된다"는
 * 각주 하나를 공유했고, 그 문장은 두 줄 모두에 대해 사실이 아니었다.
 */
export function LanguageCard({
  state,
  saving,
  deviceStorage,
}: {
  readonly state: GlobalSettingsState;
  readonly saving: boolean;
  readonly deviceStorage?: KeyValueStore | null;
}) {
  const t = useT();
  const screenStorage = useOptionalScreenStorage();
  const languages = buildLanguages(t);
  const resolvedStorage = deviceStorage !== undefined
    ? deviceStorage
    : (screenStorage?.device ?? null);
  return (
    <section className="global-settings-card" aria-label={t("settings.language.aria")}>
      <h3 className="global-settings-card-title">{t("settings.fonts.displayGroup")}</h3>
      <div className="global-settings-row" data-settings-item="appearance-language">
        <div className="global-settings-row-text">
          <p className="global-settings-resp-title">
            {t("settings.language.label")}
            <SettingsHelp title={t("settings.language.label")}>{t("settings.language.help")}</SettingsHelp>
          </p>
        </div>
        <div className="segmented language-picker" role="group" aria-label={t("settings.language.aria")}>
          <SegmentedThumb />
          {languages.map((language) => {
            const isActive = state.language === language.id;
            return (
              <button
                key={language.id}
                type="button"
                aria-pressed={isActive}
                className={`segmented-option ${isActive ? "is-active" : ""}`}
                disabled={saving}
                onClick={() => void persistDisplayLanguage(language.id, {
                  deviceStorage: resolvedStorage,
                  saveServerLanguage: (next) => setGlobalSettingsField("language", next),
                })}
              >
                {language.label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function ConsolePortCard({
  state,
  saving,
}: {
  readonly state: GlobalSettingsState;
  readonly saving: boolean;
}) {
  const t = useT();
  const consoleState = useConsoleState();
  // 폰은 같은 상태·같은 저장을 SDK 설정 키트(모드 팝업 행 · 고정 포트 입력 행 · 접속 주소 정보 행)로 읽는다.
  if (useMobileSettingsHost()) return <MobileConsolePort state={state} saving={saving} consoleState={consoleState} />;
  return (
    <section className="global-settings-card" aria-label={t("settings.port.title")}>
      <h3 className="global-settings-card-title">{t("settings.port.title")}</h3>
      <ConsolePortSettings state={state} saving={saving} consoleState={consoleState} />
    </section>
  );
}

function MobileConsolePort({ state, saving, consoleState }: {
  readonly state: GlobalSettingsState;
  readonly saving: boolean;
  readonly consoleState: ReturnType<typeof useConsoleState>;
}) {
  const t = useT();
  const machine = useMachine();
  const effectivePort = consoleState.effectivePort;
  const fallbackActive = consoleState.portMode === "static" && !consoleState.portHonored;
  const host = `127.0.0.1:${effectivePort || "..."}`;
  return (
    <SettingsGroup ariaLabel={t("settings.port.title")} title={t("settings.port.title")} note={t("settings.port.help")}>
      <SettingsItem label={t("settings.port.label")}>
        <SettingsSegments
          value={state.consolePortMode}
          options={buildPortModes(t).map((mode) => ({ value: mode.id, label: mode.label }))}
          disabled={saving}
          onChange={(next) => void setGlobalSettingsField("consolePortMode", next, machine)}
        />
      </SettingsItem>
      {state.consolePortMode === "static" ? (
        <SettingsInputRow
          label={t("settings.port.staticPort")}
          valueText={state.consoleStaticPort?.toString() ?? "—"}
          hint={t("settings.port.hint")}
          disabled={saving}
          input={{
            value: state.consoleStaticPort?.toString() ?? "",
            placeholder: "8080",
            inputMode: "numeric",
            // 데스크톱 입력칸과 같은 판정 — 범위 밖 값은 저장하지 않고 시트에 남긴다.
            onSave: async (raw) => {
              const port = Number(raw);
              if (!isValidConsoleStaticPort(port)) throw new Error(t("settings.port.hint"));
              await setGlobalSettingsField("consoleStaticPort", port, machine);
            },
          }}
        />
      ) : null}
      <SettingsInputRow
        readOnly
        label={t("settings.port.currentlyReachable")}
        valueText={`${host}${fallbackActive ? t("settings.port.dynamicSuffix") : ""}`}
        hint={fallbackActive && consoleState.requestedPort
          ? renderMessage(t("settings.port.fallback"), { port: <strong>{consoleState.requestedPort}</strong>, mode: <strong>{t("settings.port.dynamic")}</strong>, host: <strong>{host}</strong> })
          : undefined}
        input={{ value: host, onSave: () => undefined }}
      />
    </SettingsGroup>
  );
}

/**
 * Settings → Remote access. 시안 그대로 — Desktop 설치 경로, 보안 경고, 수신 주소, 이 콘솔의
 * 신원, 액세스 링크와 그것을 쓴 기기들. 각 카드는 자기 사실만 말하고 서로의 상태를 추측하지 않는다.
 */
function ConsolePortSettings({
  state,
  saving,
  consoleState,
}: {
  readonly state: GlobalSettingsState;
  readonly saving: boolean;
  readonly consoleState: ReturnType<typeof useConsoleState>;
}) {
  const t = useT();
  const machine = useMachine();
  const portModes = buildPortModes(t);
  const [draftPort, setDraftPort] = useState(state.consoleStaticPort?.toString() ?? "");
  const isFocusedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPortRef = useRef<number | null>(null);
  const effectivePort = consoleState.effectivePort;
  const fallbackActive = consoleState.portMode === "static" && !consoleState.portHonored;
  // runtimeRequestedPort는 마지막 기동에서 실제로 시도한 포트(런타임 사실)이고,
  // 다음 재시작 동작은 저장된 설정(state)으로 안내해야 한다 — 둘을 섞으면 오안내가 된다.
  const runtimeRequestedPort = consoleState.requestedPort;
  const nextRestartStatic = state.consolePortMode === "static" && state.consoleStaticPort !== null;
  const trimmedDraftPort = draftPort.trim();
  const parsedPort = Number(trimmedDraftPort);
  const draftHasValue = trimmedDraftPort.length > 0;
  const draftIsValid = draftHasValue && isValidConsoleStaticPort(parsedPort);
  const draftIsInvalid = state.consolePortMode === "static" && !draftIsValid && (draftHasValue || state.consoleStaticPort !== null);

  const savePort = useCallback((nextPort: number) => {
    if (nextPort === state.consoleStaticPort) {
      pendingPortRef.current = null;
      return;
    }
    if (saving) {
      pendingPortRef.current = nextPort;
      return;
    }
    pendingPortRef.current = null;
    void setGlobalSettingsField("consoleStaticPort", nextPort, machine).then((accepted) => {
      if (!accepted) pendingPortRef.current = nextPort;
    });
  }, [machine, saving, state.consoleStaticPort]);

  const commitPort = useCallback((raw: string) => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const trimmed = raw.trim();
    const nextPort = Number(trimmed);
    if (trimmed.length > 0 && isValidConsoleStaticPort(nextPort)) {
      savePort(nextPort);
    } else {
      pendingPortRef.current = null;
    }
  }, [savePort]);

  useEffect(() => {
    if (!saving && pendingPortRef.current !== null) {
      const queued = pendingPortRef.current;
      pendingPortRef.current = null;
      if (queued !== state.consoleStaticPort) {
        void setGlobalSettingsField("consoleStaticPort", queued, machine).then((accepted) => {
          if (!accepted) pendingPortRef.current = queued;
        });
      }
    }
  }, [saving, state.consoleStaticPort, machine]);

  useEffect(() => {
    if (!isFocusedRef.current && pendingPortRef.current === null) {
      setDraftPort(state.consoleStaticPort?.toString() ?? "");
    }
  }, [state.consoleStaticPort]);

  useEffect(() => () => {
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
  }, []);

  return (
    <div className="global-settings-row is-stack console-port-row" data-settings-item="connectivity-console-port">
      <div className="global-settings-row-text">
        <p className="global-settings-resp-title">
          {t("settings.port.label")}
          <SettingsHelp title={t("settings.port.label")}>{t("settings.port.help")}</SettingsHelp>
        </p>
      </div>
      <div className="console-port-control">
        <div className="segmented" role="group" aria-label={t("settings.port.modeAria")}>
          <SegmentedThumb />
          {portModes.map((mode) => {
            const isActive = state.consolePortMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                aria-pressed={isActive}
                className={`segmented-option ${isActive ? "is-active" : ""}`}
                disabled={saving}
                onClick={() => void setGlobalSettingsField("consolePortMode", mode.id, machine)}
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        <div className={`console-port-reveal ${state.consolePortMode === "static" ? "is-open" : ""}`}>
          <div className="console-port-reveal-inner">
            <label className="console-port-input-label" htmlFor="console-static-port-input">{t("settings.port.staticPort")}</label>
            <input
              id="console-static-port-input"
              className={`console-port-input ${draftIsInvalid ? "is-invalid" : ""}`}
              inputMode="numeric"
              placeholder="8080"
              value={draftPort}
              aria-invalid={draftIsInvalid}
              aria-describedby="console-static-port-hint"
              onFocus={() => { isFocusedRef.current = true; }}
              onBlur={(event) => {
                isFocusedRef.current = false;
                commitPort(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitPort(event.currentTarget.value);
              }}
              onChange={(event) => {
                const next = event.target.value;
                setDraftPort(next);
                if (saveTimerRef.current !== null) {
                  clearTimeout(saveTimerRef.current);
                  saveTimerRef.current = null;
                }
                const trimmed = next.trim();
                const nextPort = Number(trimmed);
                if (trimmed.length > 0 && isValidConsoleStaticPort(nextPort)) {
                  saveTimerRef.current = setTimeout(() => {
                    saveTimerRef.current = null;
                    savePort(nextPort);
                  }, 400);
                } else {
                  pendingPortRef.current = null;
                }
              }}
            />
            <span id="console-static-port-hint" className={`console-port-hint ${draftIsInvalid ? "is-invalid" : ""}`}>
              {draftIsInvalid && state.consoleStaticPort !== null
                ? t("settings.port.hintKept", { port: state.consoleStaticPort })
                : t("settings.port.hint")}
            </span>
          </div>
        </div>

        <div className={`console-port-effective ${fallbackActive ? "is-fallback" : ""}`} aria-live="polite">
          <span className="console-port-effective-dot" aria-hidden="true" />
          <div>
            <p className="console-port-effective-label">{t("settings.port.currentlyReachable")}</p>
            <p className="console-port-effective-value">
              127.0.0.1:<span>{effectivePort || "..."}</span>{fallbackActive ? t("settings.port.dynamicSuffix") : ""}
            </p>
          </div>
        </div>

        {fallbackActive && runtimeRequestedPort ? (
          <div className="console-port-warning" role="status">
            {renderMessage(t("settings.port.fallback"), {
              port: <strong>{runtimeRequestedPort}</strong>,
              mode: <strong>{t("settings.port.dynamic")}</strong>,
              host: <strong>{`127.0.0.1:${effectivePort || "..."}`}</strong>,
            })}{" "}
            {nextRestartStatic
              ? renderMessage(t("settings.port.nextRestartStatic"), {
                  port: <strong>{state.consoleStaticPort}</strong>,
                })
              : t("settings.port.nextRestartDynamic")}
          </div>
        ) : null}

      </div>
    </div>
  );
}

function isValidConsoleStaticPort(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_CONSOLE_STATIC_PORT && value <= MAX_CONSOLE_STATIC_PORT;
}

export function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.4" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.4 10.4 14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return <MenuCheckGlyph />;
}
