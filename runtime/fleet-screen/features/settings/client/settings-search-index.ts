import { createContext, useContext, useEffect, useRef } from "react";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import type { CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import {
  CORE_SHORTCUT_COMMANDS,
  companionShortcutCommandId,
} from "../../../core/client/src/integration/shortcut-bindings.js";
import { usableCompanionShortcuts } from "../../../core/client/src/integration/shortcuts.js";
import { getT as getBrowserT } from "../../browser/client/i18n.js";
import { getT as getTerminalT } from "../../execution/client/agent/i18n/index.js";
import type { CompanionPanelDescriptor } from "../../execution/shared/client-contract.js";
import type { PluginSettingsNavItem, SettingsSectionId, SettingsSectionNavItem } from "./sections.js";
import { pluginSettingsSectionId } from "./settings-entry.js";

export type SettingsRevealKey =
  | "cjk-fonts"
  | "remote-share"
  | "remote-advanced"
  | "remote-connect"
  | "archive-retention";

export interface SettingsRevealRequest {
  readonly seq: number;
  readonly sectionId: SettingsSectionId;
  readonly itemId: string;
  readonly revealKey?: SettingsRevealKey;
  readonly fallbackId?: string;
}

export interface SettingsSearchItem {
  readonly id: string;
  readonly sectionId: SettingsSectionId;
  readonly label: string;
  readonly path: string;
  /** 항목 고유 직접 별칭(라벨 바로 다음 우선순위로 랭킹된다). */
  readonly directAliases: readonly string[];
  /** 보조 설명·섹션 키워드(직접 별칭보다 낮은 우선순위로 랭킹된다). */
  readonly keywords: string;
  /** 전체 토큰 매칭용 통합 소문자 색인. */
  readonly haystack: string;
  readonly revealKey?: SettingsRevealKey;
  readonly fallbackId?: string;
}

interface ObjectiveRecordKindSummary {
  readonly pluginId: string | null;
  readonly companions?: readonly CompanionPanelDescriptor[];
}

export interface BuildSettingsSearchItemsInput {
  readonly t: Translate<CoreMessageKey>;
  readonly locale: ConsoleLocale;
  readonly available: ReadonlySet<string>;
  readonly coreSections: readonly SettingsSectionNavItem[];
  readonly pluginSections: readonly PluginSettingsNavItem[];
  readonly objectiveRecordKinds: readonly ObjectiveRecordKindSummary[];
  readonly hasRemoteAccess: boolean;
  readonly hasCompanion: boolean;
}

const CATALOG_SECTION_ID = pluginSettingsSectionId(null, "agent-cli");

/** 모달 검색 이동 시 활성 섹션이 접힘 영역을 자동으로 펼칠 수 있도록 전달하는 컨텍스트. */
export const SettingsRevealContext = createContext<SettingsRevealRequest | null>(null);

/**
 * 개별 섹션이 접혀 있는 영역(`<details>`·보조 탭·드로어)을 검색 이동 시 자동으로 펼치도록 구독하는 훅.
 * 같은 `seq`에 대해서는 한 번만 실행된다.
 */
export function useSettingsRevealKey(key: SettingsRevealKey, onReveal: () => void): void {
  const request = useContext(SettingsRevealContext);
  const callbackRef = useRef(onReveal);
  callbackRef.current = onReveal;
  const handledSeqRef = useRef(0);

  useEffect(() => {
    if (!request || request.revealKey !== key) return;
    if (handledSeqRef.current === request.seq) return;
    handledSeqRef.current = request.seq;
    callbackRef.current();
  }, [key, request]);
}

function makeItem(input: {
  readonly id: string;
  readonly sectionId: SettingsSectionId;
  readonly label: string;
  readonly path: string;
  readonly directAliases?: readonly string[];
  readonly keywords?: readonly string[];
  readonly revealKey?: SettingsRevealKey;
  readonly fallbackId?: string;
}): SettingsSearchItem {
  const directAliases = (input.directAliases ?? [])
    .map((alias) => alias.trim().toLowerCase())
    .filter(Boolean);
  const keywords = (input.keywords ?? [])
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const haystack = [input.label, input.path, ...directAliases, keywords]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return {
    id: input.id,
    sectionId: input.sectionId,
    label: input.label,
    path: input.path,
    directAliases,
    keywords,
    haystack,
    ...(input.revealKey ? { revealKey: input.revealKey } : {}),
    ...(input.fallbackId ? { fallbackId: input.fallbackId } : {}),
  };
}

const SHORTCUT_EXTRA_KEYWORDS: Readonly<Record<string, string>> = {
  "console.command-board": "플로우 목표 보드 command board flow",
  "console.search-ops": "검색 목표로 이동 search palette jump",
  "console.command-palette": "커맨드 팔레트 command palette",
  "console.new-taskforce": "새 태스크포스 taskforce",
  "console.undo-close": "닫기 취소 undo close",
};

/**
 * 8개 섹션(및 동적 플러그인 섹션)의 항목 단위 검색 색인을 조립한다.
 * 반드시 현재 호스트·빌드에서 노출 가능한 `available` 섹션과 활성 기능(`hasRemoteAccess`, `hasCompanion`)만 포함하고,
 * 각 항목에는 자기 고유 별칭·키워드만 실어 다른 항목의 키워드가 끼어들지 않게 한다.
 */
export function buildSettingsSearchItems(input: BuildSettingsSearchItemsInput): readonly SettingsSearchItem[] {
  const { t, locale, available, coreSections, pluginSections, objectiveRecordKinds, hasRemoteAccess, hasCompanion } = input;
  const items: SettingsSearchItem[] = [];
  const coreLabel = (id: string, fallback: string) =>
    coreSections.find((section) => section.id === id)?.label ?? fallback;

  if (available.has("appearance")) {
    const appearance = coreLabel("appearance", t("settings.core.appearance.label"));
    const displayGroup = t("settings.fonts.displayGroup");
    const themeTitle = t("settings.theme.title");
    const sidebarTitle = t("settings.sidebar.title");
    const avatarTitle = t("settings.avatar.title");
    const fontsTitle = t("settings.fonts.title");
    const cjkTitle = t("settings.fonts.advanced");

    items.push(
      makeItem({
        id: "appearance-language",
        sectionId: "appearance",
        label: t("settings.language.label"),
        path: `${appearance} › ${displayGroup}`,
        directAliases: [t("settings.language.title"), "언어", "language", "locale"],
        keywords: [t("settings.core.language.keywords"), "auto english 한국어 영어 로케일 번역"],
      }),
      makeItem({
        id: "appearance-theme",
        sectionId: "appearance",
        label: `${themeTitle} (${t("settings.theme.group.dark")} · ${t("settings.theme.group.light")})`,
        path: `${appearance} › ${themeTitle}`,
        directAliases: [t("settings.theme.label"), "다크", "라이트", "테마", "theme", "dark", "light"],
        keywords: ["color scheme 색 구성 배색 화면 모드"],
      }),
      makeItem({
        id: "appearance-motion-light",
        sectionId: "appearance",
        label: t("settings.motion.light"),
        path: `${appearance} › ${themeTitle}`,
        directAliases: ["가벼운 모션", "light motion"],
        keywords: ["motion gpu animation 모션 애니메이션 절약"],
      }),
      makeItem({
        id: "appearance-motion-unfocused",
        sectionId: "appearance",
        label: t("settings.motion.unfocused"),
        path: `${appearance} › ${themeTitle}`,
        directAliases: ["비포커스 프레임", "unfocused frame rate"],
        keywords: ["fps frame rate unfocused background 프레임 비포커스 백그라운드 모션"],
      }),
      makeItem({
        id: "appearance-bubble-color",
        sectionId: "appearance",
        label: t("settings.motion.taskforceBubbleColor"),
        path: `${appearance} › ${themeTitle}`,
        directAliases: ["말풍선 컬러", "taskforce bubble color"],
        keywords: ["taskforce bubble color border 태스크포스 말풍선 테두리"],
      }),
      makeItem({
        id: "appearance-sidebar-hide-commanders",
        sectionId: "appearance",
        label: t("settings.sidebar.hideCommanders"),
        path: `${appearance} › ${sidebarTitle}`,
        directAliases: ["지휘관 숨기기", "사이드바 지휘관 숨기기", "hide commanders", "sidebar commanders"],
        keywords: ["sidebar commander hide left admiral 사이드바 지휘관 숨김 숨기기 좌측 왼쪽 제독"],
      }),
      makeItem({
        id: "appearance-avatar-fuzz",
        sectionId: "appearance",
        label: t("settings.avatar.fuzz"),
        path: `${appearance} › ${avatarTitle}`,
        directAliases: ["털길이", "솜결", "avatar fuzz", "fuzz"],
        keywords: ["avatar plush fur 아바타 플러시 몽글 질감"],
      }),
      makeItem({
        id: "appearance-sidebar-commander-avatar",
        sectionId: "appearance",
        label: t("settings.avatar.sidebarCommander"),
        path: `${appearance} › ${avatarTitle}`,
        directAliases: ["지휘관 아바타", "사이드바 지휘관 아바타", "sidebar commander avatar", "commander avatar"],
        keywords: ["avatar 3d sidebar commander 아바타 몽글 사이드바 지휘관 좌측"],
      }),
      makeItem({
        id: "appearance-font-ui",
        sectionId: "appearance",
        label: `${t("settings.fonts.ui")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        directAliases: ["UI 글꼴", "ui font"],
        keywords: [t("settings.fonts.uiHint"), "font ui menu button tab size 글꼴 서체 폰트 메뉴 버튼 탭 크기"],
      }),
      makeItem({
        id: "appearance-font-content",
        sectionId: "appearance",
        label: `${t("settings.fonts.content")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        directAliases: ["콘텐츠 글꼴", "본문 글꼴", "content font"],
        keywords: [t("settings.fonts.contentHint"), "font content chat document body 글꼴 서체 폰트 본문 채팅 문서"],
      }),
      makeItem({
        id: "appearance-font-code",
        sectionId: "appearance",
        label: `${t("settings.fonts.code")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        directAliases: ["코드 글꼴", "code font", "monospace"],
        keywords: [t("settings.fonts.codeHint"), "font code monospace jetbrains 글꼴 서체 폰트 코드 모노스페이스"],
      }),
      makeItem({
        id: "appearance-font-cjk",
        sectionId: "appearance",
        label: `${cjkTitle} (CJK)`,
        path: `${appearance} › ${fontsTitle} › ${cjkTitle}`,
        revealKey: "cjk-fonts",
        directAliases: ["CJK", "한글 글꼴", "cjk font", "hangul font"],
        keywords: ["korean fallback font 한글 글꼴 고급"],
      }),
    );
  }

  if (available.has("shortcuts")) {
    const shortcutsLabel = coreLabel("shortcuts", t("settings.core.shortcuts.label"));
    const companionGroup = t("settings.shortcuts.groupCompanion");
    const shortcutKeywords = t("settings.core.shortcuts.keywords");
    for (const command of CORE_SHORTCUT_COMMANDS) {
      const label = t(command.descriptionKey);
      items.push(
        makeItem({
          id: `shortcut-${command.id}`,
          sectionId: "shortcuts",
          label,
          path: `${shortcutsLabel} › Console`,
          fallbackId: "shortcuts-root",
          keywords: [shortcutKeywords, SHORTCUT_EXTRA_KEYWORDS[command.id] ?? "", "단축키 shortcut keybinding"],
        }),
      );
    }
    const seen = new Set<string>();
    for (const kind of objectiveRecordKinds) {
      for (const companion of usableCompanionShortcuts(kind.companions ?? []) as readonly CompanionPanelDescriptor[]) {
        if (!companion.shortcut) continue;
        const commandId = companionShortcutCommandId(kind.pluginId, companion.id);
        if (seen.has(commandId)) continue;
        seen.add(commandId);
        const title = t("shortcuts.objectiveRecords.toggleCompanion", {
          title: resolveLocalizedText(companion.title, locale),
        });
        items.push(
          makeItem({
            id: `shortcut-${commandId}`,
            sectionId: "shortcuts",
            label: title,
            path: `${shortcutsLabel} › ${companionGroup}`,
            fallbackId: "shortcuts-root",
            keywords: [shortcutKeywords, "단축키 shortcut companion 패널"],
          }),
        );
      }
    }
  }

  if (available.has(CATALOG_SECTION_ID)) {
    const modelsSection = pluginSections.find((section) => section.id === CATALOG_SECTION_ID);
    const modelsLabel = modelsSection?.sectionTitle ?? getTerminalT(locale)("terminal.settings.agentCli");
    const terminalT = getTerminalT(locale);
    const compactLabel = terminalT("terminal.settings.compactTiming");
    items.push(
      makeItem({
        id: "models-pool",
        sectionId: CATALOG_SECTION_ID,
        label: terminalT("terminal.settings.modelProviders"),
        path: modelsLabel,
        directAliases: ["모델 열기", "공급자 로그인", "라우팅 풀", "model providers", "routing pool"],
        keywords: ["model provider login claude codex antigravity api key 공급자 모델 로그인 키 배정 위임"],
      }),
      makeItem({
        id: "models-compact",
        sectionId: CATALOG_SECTION_ID,
        label: compactLabel,
        path: `${modelsLabel} › ${compactLabel}`,
        directAliases: ["압축 시점", "compact timing", "auto compact"],
        keywords: ["compact auto early late custom context window token 컨텍스트 창 토큰"],
      }),
      makeItem({
        id: "models-preview",
        sectionId: CATALOG_SECTION_ID,
        label: terminalT("terminal.settings.compactTimingPreview"),
        path: `${modelsLabel} › ${compactLabel}`,
        directAliases: ["미리보기 모델", "preview model"],
        keywords: ["preview model context window 컨텍스트 창"],
      }),
    );
  }

  if (available.has("connectivity")) {
    const connectivityLabel = coreLabel(
      "connectivity",
      hasRemoteAccess ? t("settings.remote.title") : t("settings.core.connectivity.label"),
    );
    if (hasRemoteAccess) {
      items.push(
        makeItem({
          id: "connectivity-remote-share",
          sectionId: "connectivity",
          label: t("settings.remote.tab.share"),
          path: connectivityLabel,
          revealKey: "remote-share",
          directAliases: ["원격 접속", "페어링", "QR", "Tailscale", "remote access", "pairing"],
          keywords: [t("settings.core.connectivity.remoteKeywords"), "lan share 허용 공유"],
        }),
        makeItem({
          id: "connectivity-remote-advanced",
          sectionId: "connectivity",
          label: t("settings.remote.advanced.title"),
          path: `${connectivityLabel} › ${t("settings.remote.step1.badgeAdvanced")}`,
          revealKey: "remote-advanced",
          directAliases: ["인증서 신원", "수신 포트", "수신 주소", "certificate fingerprint", "listen port"],
          keywords: ["certificate fingerprint rotate listen address port tls 갱신"],
        }),
        makeItem({
          id: "connectivity-remote-connect",
          sectionId: "connectivity",
          label: t("settings.remote.tab.connect"),
          path: `${connectivityLabel} › ${t("settings.remote.tab.connect")}`,
          revealKey: "remote-connect",
          directAliases: ["다른 Console", "호스트 추가", "remote hosts", "connect console"],
          keywords: ["connect remote host other console 다른 콘솔 원격 연결"],
        }),
      );
    }
    items.push(
      makeItem({
        id: "connectivity-console-port",
        sectionId: "connectivity",
        label: t("settings.port.title"),
        path: `${connectivityLabel} › ${t("settings.port.title")}`,
        directAliases: ["콘솔 포트", "고정 포트", "동적 포트", "console port", "static port", "dynamic port"],
        keywords: [
          t("settings.port.label"),
          t("settings.port.dynamic"),
          t("settings.port.static"),
          "loopback 127.0.0.1 포트 방식",
        ],
      }),
    );
  }

  if (available.has("browser")) {
    const browserLabel = coreLabel("browser", t("settings.core.browser.label"));
    const browserT = getBrowserT(locale);
    const passwordsTitle = browserT("terminal.browser.passwords.title");
    items.push(
      makeItem({
        id: "browser-suggestions",
        sectionId: "browser",
        label: browserT("terminal.browser.suggestions.title"),
        path: `${browserLabel} › ${browserT("terminal.browser.title")}`,
        directAliases: ["검색어 제안", "주소 제안", "search suggestions", "autocomplete"],
        keywords: ["browser google address 플릿 브라우저 주소 자동완성"],
      }),
      makeItem({
        id: "browser-fleet-chrome",
        sectionId: "browser",
        label: browserT("terminal.browser.chrome.title"),
        path: `${browserLabel} › ${browserT("terminal.browser.chrome.title")}`,
        directAliases: ["플릿 크롬", "Fleet Chrome", "크롬", "chrome"],
        keywords: ["확장 extension 연결 connect 재연결 reconnect 다시 연결 끊김 disconnected chrome://extensions 로그인된 signed-in"],
      }),
      makeItem({
        id: "browser-password-offer",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.offer"),
        path: `${browserLabel} › ${passwordsTitle}`,
        directAliases: ["비밀번호 저장 제안", "비밀번호", "offer to save passwords", "password"],
        keywords: ["password autofill 자동완성"],
      }),
      makeItem({
        id: "browser-password-list",
        sectionId: "browser",
        label: passwordsTitle,
        path: `${browserLabel} › ${passwordsTitle}`,
        directAliases: ["저장된 비밀번호", "비밀번호 금고", "saved passwords", "password vault"],
        keywords: ["account site 계정 사이트"],
      }),
      makeItem({
        id: "browser-password-never",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.neverTitle"),
        path: `${browserLabel} › ${passwordsTitle}`,
        directAliases: ["저장 안 함", "never save passwords"],
        keywords: ["password exception 비밀번호 예외"],
      }),
    );
  }

  if (available.has("computer-use")) {
    const computerUseLabel = coreLabel("computer-use", t("settings.computerUse.title"));
    items.push(
      makeItem({
        id: "computer-use-enabled",
        sectionId: "computer-use",
        label: computerUseLabel,
        path: t("settings.group.machine"),
        directAliases: ["컴퓨터 사용", "Computer Use"],
        keywords: ["accessibility screen recording permission 권한 화면 기록 손쉬운 사용"],
      }),
      makeItem({
        id: "computer-use-remote-preview",
        sectionId: "computer-use",
        label: t("settings.computerUse.remotePreview"),
        path: computerUseLabel,
        fallbackId: "computer-use-enabled",
        directAliases: ["창 미리보기 공유", "원격 미리보기", "remote preview"],
        keywords: ["window share computer use 원격 기기 화면 공유"],
      }),
    );
  }

  if (available.has("advanced")) {
    const advancedLabel = coreLabel("advanced", t("settings.core.advanced.label"));
    const backendApiLabel = t("settings.core.backendApi.label");
    items.push(
      makeItem({
        id: "advanced-backend-api",
        sectionId: "advanced",
        label: backendApiLabel,
        path: `${advancedLabel} › ${backendApiLabel}`,
        directAliases: ["Backend API", "백엔드 API", "API 카탈로그"],
        keywords: [t("settings.core.advanced.keywords"), "route endpoint http sse gate catalog 고급 라우트 엔드포인트 카탈로그"],
      }),
    );
  }

  if (available.has("experiments")) {
    const experimentsLabel = coreLabel("experiments", t("settings.core.experiments.label"));
    const aiCardLabel = t("settings.experiments.aiCard");
    items.push(
      makeItem({
        id: "experiments-admiral",
        sectionId: "experiments",
        label: t("settings.admiral.title"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        directAliases: ["제독", "Admiral"],
        keywords: ["personal agent routing activity operations rail 개인 에이전트 라우팅 활동 작전 레일"],
      }),
      makeItem({
        id: "experiments-the-world",
        sectionId: "experiments",
        label: t("settings.theWorld.title"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        directAliases: ["더 월드", "The World"],
        keywords: ["3d village meadow 초원 마을"],
      }),
    );
    if (hasCompanion) {
      items.push(
        makeItem({
          id: "experiments-desktop-companion",
          sectionId: "experiments",
          label: t("settings.desktopCompanion.title"),
          path: `${experimentsLabel} › ${aiCardLabel}`,
          directAliases: ["데스크톱 컴패니언", "컴패니언", "Desktop Companion", "companion"],
          keywords: ["overlay shortcut 오버레이 단축키"],
        }),
      );
    }
    for (const plugin of pluginSections) {
      if (plugin.group !== "experiments") continue;
      items.push(
        makeItem({
          id: `experiment-plugin-${plugin.id}`,
          sectionId: "experiments",
          label: plugin.sectionTitle,
          path: `${experimentsLabel} › ${plugin.pluginLabel}`,
          keywords: plugin.entries,
        }),
      );
    }
  }

  if (available.has("archive")) {
    const archiveLabel = coreLabel("archive", t("archive.title"));
    const retentionLabel = t("archive.retention.label");
    items.push(
      makeItem({
        id: "archive-retention",
        sectionId: "archive",
        label: retentionLabel,
        path: `${archiveLabel} › ${retentionLabel}`,
        revealKey: "archive-retention",
        directAliases: ["자동 정리", "자동 삭제", "auto delete", "retention"],
        keywords: ["archive days 보관함 삭제 주기 일수 정책"],
      }),
      makeItem({
        id: "archive-search",
        sectionId: "archive",
        label: t("archive.search"),
        path: archiveLabel,
        directAliases: ["보관함 검색", "보관함", "archive"],
        keywords: ["filter restore delete purge 필터 복원 영구 삭제"],
      }),
    );
  }

  // 그 밖의 동적 플러그인 섹션도 빠짐없이 검색 대상에 올린다.
  for (const plugin of pluginSections) {
    if (plugin.group === "experiments" || plugin.id === CATALOG_SECTION_ID || !available.has(plugin.id)) continue;
    items.push(
      makeItem({
        id: `plugin-${plugin.id}`,
        sectionId: plugin.id,
        label: plugin.sectionTitle,
        path: plugin.pluginLabel,
        keywords: plugin.entries,
      }),
    );
  }

  return items;
}

/**
 * 검색 랭킹: 라벨 정확(6) > 라벨 접두(5) > 라벨 부분(4) > 직접 별칭 정확/접두(3.5) >
 * 직접 별칭 부분(3) > 경로 일치(2) > 보조/섹션 키워드 일치(1).
 */
function scoreSearchItem(item: SettingsSearchItem, full: string, tokens: readonly string[]): number {
  const lowerLabel = item.label.toLowerCase();
  if (lowerLabel === full) return 6;
  if (lowerLabel.startsWith(full)) return 5;
  if (lowerLabel.includes(full) || tokens.every((token) => lowerLabel.includes(token))) return 4;

  let aliasScore = 0;
  for (const alias of item.directAliases) {
    if (alias === full || alias.startsWith(full)) {
      aliasScore = Math.max(aliasScore, 3.5);
    } else if (alias.includes(full) || tokens.every((token) => alias.includes(token))) {
      aliasScore = Math.max(aliasScore, 3);
    }
  }
  if (aliasScore > 0) return aliasScore;

  const lowerPath = item.path.toLowerCase();
  if (lowerPath.includes(full) || tokens.every((token) => lowerPath.includes(token))) return 2;
  return 1;
}

export function matchSettingsSearchItems(
  items: readonly SettingsSearchItem[],
  query: string,
): readonly SettingsSearchItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const full = tokens.join(" ");
  const scored: { readonly item: SettingsSearchItem; readonly score: number }[] = [];
  for (const item of items) {
    if (!tokens.every((token) => item.haystack.includes(token))) continue;
    scored.push({ item, score: scoreSearchItem(item, full, tokens) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

const FALLBACK_SELECTORS: Readonly<Record<string, string>> = {
  "appearance-language": ".language-picker",
  "appearance-theme": ".theme-grid",
  "appearance-avatar-fuzz": ".settings-avatar-preview",
  "appearance-font-ui": '[data-font-axis="ui"]',
  "appearance-font-content": '[data-font-axis="content"]',
  "appearance-font-code": '[data-font-axis="code"]',
  "appearance-font-cjk": ".settings-font-advanced",
  "shortcuts-root": ".global-settings-shortcut-groups",
  "connectivity-remote-share": ".remote-section",
  "connectivity-remote-advanced": ".remote-advanced",
  "connectivity-remote-connect": ".remote-section",
  "connectivity-console-port": ".console-port-row",
  "browser-password-list": ".settings-password-toolbar",
  "advanced-backend-api": ".backend-api-section",
  "experiments-the-world": "[data-the-world-row]",
  "archive-retention": ".archive-retention",
  "archive-search": ".archive-sheet-toolbar, .archive-sheet-search",
};

/**
 * `data-settings-item` 속성으로 대상을 먼저 찾고, `allowFallback`이 참일 때만 `fallbackId`나 기존 섹션 앵커로 내려간다.
 * 대상이 닫힌 `<details>` 안에 있으면 즉시 펼쳐 가시화한다.
 */
export function resolveSettingsItemElement(
  root: HTMLElement,
  request: SettingsRevealRequest,
  options?: { readonly allowFallback?: boolean },
): HTMLElement | null {
  const allowFallback = options?.allowFallback ?? true;
  const byId = root.querySelector<HTMLElement>(`[data-settings-item="${escapeAttrValue(request.itemId)}"]`);
  let target: HTMLElement | null = byId;
  if (!target && allowFallback) {
    target = request.fallbackId
      ? root.querySelector<HTMLElement>(`[data-settings-item="${escapeAttrValue(request.fallbackId)}"]`)
      : null;
  }
  if (!target && allowFallback) {
    const selector = FALLBACK_SELECTORS[request.itemId]
      ?? (request.fallbackId ? FALLBACK_SELECTORS[request.fallbackId] : undefined);
    if (selector) {
      const matched = root.querySelector<HTMLElement>(selector);
      target = matched?.closest<HTMLElement>(".global-settings-row, .fc-settings-row, details, section") ?? matched;
    }
  }
  if (!target) return null;
  let details = target.tagName === "DETAILS" ? (target as HTMLDetailsElement) : target.closest("details");
  while (details) {
    if (!details.open) details.open = true;
    details = details.parentElement?.closest("details") ?? null;
  }
  return target;
}
