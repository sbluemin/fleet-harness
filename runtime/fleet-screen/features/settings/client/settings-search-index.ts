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

const GATEWAY_SECTION_ID = pluginSettingsSectionId(null, "agent-cli");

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
  readonly aliases?: readonly string[];
  readonly revealKey?: SettingsRevealKey;
  readonly fallbackId?: string;
}): SettingsSearchItem {
  const haystack = [input.label, input.path, ...(input.aliases ?? [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return {
    id: input.id,
    sectionId: input.sectionId,
    label: input.label,
    path: input.path,
    haystack,
    ...(input.revealKey ? { revealKey: input.revealKey } : {}),
    ...(input.fallbackId ? { fallbackId: input.fallbackId } : {}),
  };
}

const SHORTCUT_EXTRA_ALIASES: Readonly<Record<string, string>> = {
  "console.command-board": "플로우 목표 보드 command board flow",
  "console.search-ops": "검색 목표로 이동 search palette jump",
  "console.command-palette": "커맨드 팔레트 command palette",
  "console.new-taskforce": "새 태스크포스 taskforce",
  "console.undo-close": "닫기 취소 undo close",
};

/**
 * 8개 섹션(및 동적 플러그인 섹션)의 항목 단위 검색 색인을 조립한다.
 * 반드시 현재 호스트·빌드에서 노출 가능한 `available` 섹션과 활성 기능(`hasRemoteAccess`, `hasCompanion`)만 포함한다.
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
    const avatarTitle = t("settings.avatar.title");
    const fontsTitle = t("settings.fonts.title");
    const cjkTitle = t("settings.fonts.advanced");

    items.push(
      makeItem({
        id: "appearance-language",
        sectionId: "appearance",
        label: t("settings.language.label"),
        path: `${appearance} › ${displayGroup}`,
        aliases: [t("settings.core.language.keywords"), t("settings.language.title"), "language locale auto english 한국어 영어 언어 로케일"],
      }),
      makeItem({
        id: "appearance-theme",
        sectionId: "appearance",
        label: `${themeTitle} (${t("settings.theme.group.dark")} · ${t("settings.theme.group.light")})`,
        path: `${appearance} › ${themeTitle}`,
        aliases: [t("settings.theme.label"), t("settings.core.appearance.keywords"), "theme dark light color scheme 다크 라이트 테마 색 구성 배색"],
      }),
      makeItem({
        id: "appearance-motion-light",
        sectionId: "appearance",
        label: t("settings.motion.light"),
        path: `${appearance} › ${themeTitle}`,
        aliases: ["motion gpu animation 모션 애니메이션 절약"],
      }),
      makeItem({
        id: "appearance-motion-unfocused",
        sectionId: "appearance",
        label: t("settings.motion.unfocused"),
        path: `${appearance} › ${themeTitle}`,
        aliases: ["fps frame rate unfocused background 프레임 비포커스 백그라운드 모션"],
      }),
      makeItem({
        id: "appearance-bubble-color",
        sectionId: "appearance",
        label: t("settings.motion.taskforceBubbleColor"),
        path: `${appearance} › ${themeTitle}`,
        aliases: ["taskforce bubble color border 태스크포스 말풍선 컬러 테두리"],
      }),
      makeItem({
        id: "appearance-avatar-fuzz",
        sectionId: "appearance",
        label: t("settings.avatar.fuzz"),
        path: `${appearance} › ${avatarTitle}`,
        aliases: ["avatar fuzz plush fur 털길이 솜결 아바타 플러시 몽글"],
      }),
      makeItem({
        id: "appearance-font-ui",
        sectionId: "appearance",
        label: `${t("settings.fonts.ui")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        aliases: [t("settings.fonts.uiHint"), "font ui menu button tab size 글꼴 서체 폰트 메뉴 버튼 탭 크기"],
      }),
      makeItem({
        id: "appearance-font-content",
        sectionId: "appearance",
        label: `${t("settings.fonts.content")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        aliases: [t("settings.fonts.contentHint"), "font content chat document body 글꼴 서체 폰트 본문 채팅 문서"],
      }),
      makeItem({
        id: "appearance-font-code",
        sectionId: "appearance",
        label: `${t("settings.fonts.code")} · ${fontsTitle}`,
        path: `${appearance} › ${fontsTitle}`,
        aliases: [t("settings.fonts.codeHint"), "font code monospace jetbrains 글꼴 서체 폰트 코드 모노스페이스"],
      }),
      makeItem({
        id: "appearance-font-cjk",
        sectionId: "appearance",
        label: `${cjkTitle} (CJK)`,
        path: `${appearance} › ${fontsTitle} › ${cjkTitle}`,
        revealKey: "cjk-fonts",
        aliases: ["cjk hangul korean fallback font 한글 글꼴 고급"],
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
          aliases: [shortcutKeywords, SHORTCUT_EXTRA_ALIASES[command.id] ?? "", "단축키 shortcut keybinding"],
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
            aliases: [shortcutKeywords, "단축키 shortcut companion 패널"],
          }),
        );
      }
    }
  }

  if (available.has(GATEWAY_SECTION_ID)) {
    const gatewaySection = pluginSections.find((section) => section.id === GATEWAY_SECTION_ID);
    const gatewayLabel = gatewaySection?.sectionTitle ?? getTerminalT(locale)("terminal.settings.agentCli");
    const terminalT = getTerminalT(locale);
    const compactLabel = terminalT("terminal.settings.compactTiming");
    const diagLabel = terminalT("terminal.settings.aiGatewayDiagnostics");
    items.push(
      makeItem({
        id: "gateway-models",
        sectionId: GATEWAY_SECTION_ID,
        label: terminalT("terminal.settings.aiGatewayProviders"),
        path: gatewayLabel,
        aliases: [
          ...(gatewaySection?.entries ?? []),
          "model gateway provider login routing pool claude codex gemini antigravity api key 공급자 모델 로그인 라우팅 풀 배정 위임",
        ],
      }),
      makeItem({
        id: "gateway-compact",
        sectionId: GATEWAY_SECTION_ID,
        label: compactLabel,
        path: `${gatewayLabel} › ${compactLabel}`,
        aliases: ["compact timing auto early late custom context window token 압축 시점 컨텍스트 창 토큰"],
      }),
      makeItem({
        id: "gateway-preview",
        sectionId: GATEWAY_SECTION_ID,
        label: terminalT("terminal.settings.compactTimingPreview"),
        path: `${gatewayLabel} › ${compactLabel}`,
        aliases: ["preview model context window 미리보기 모델 컨텍스트 창"],
      }),
      makeItem({
        id: "gateway-wirelog",
        sectionId: GATEWAY_SECTION_ID,
        label: terminalT("terminal.settings.aiGatewayWireLog"),
        path: `${gatewayLabel} › ${diagLabel}`,
        aliases: ["wire log diagnostics debug plain text 와이어 로그 진단 디버그 평문"],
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
          aliases: [t("settings.core.connectivity.remoteKeywords"), "remote access pairing qr tailscale lan share 원격 접속 허용 페어링 공유"],
        }),
        makeItem({
          id: "connectivity-remote-advanced",
          sectionId: "connectivity",
          label: t("settings.remote.advanced.title"),
          path: `${connectivityLabel} › ${t("settings.remote.step1.badgeAdvanced")}`,
          revealKey: "remote-advanced",
          aliases: ["certificate fingerprint rotate listen address port tls 인증서 신원 갱신 수신 주소 수신 포트"],
        }),
        makeItem({
          id: "connectivity-remote-connect",
          sectionId: "connectivity",
          label: t("settings.remote.tab.connect"),
          path: `${connectivityLabel} › ${t("settings.remote.tab.connect")}`,
          revealKey: "remote-connect",
          aliases: ["connect remote host other console 다른 콘솔 호스트 추가 원격 연결"],
        }),
      );
    }
    items.push(
      makeItem({
        id: "connectivity-console-port",
        sectionId: "connectivity",
        label: t("settings.port.title"),
        path: `${connectivityLabel} › ${t("settings.port.title")}`,
        aliases: [
          t("settings.port.label"),
          t("settings.port.dynamic"),
          t("settings.port.static"),
          t("settings.core.connectivity.keywords"),
          "console port dynamic static loopback 127.0.0.1 콘솔 포트 동적 고정 포트 방식",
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
        aliases: [t("settings.core.browser.keywords"), "browser suggestions autocomplete google address 검색어 제안 주소 자동완성 브라우저"],
      }),
      makeItem({
        id: "browser-password-offer",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.offer"),
        path: `${browserLabel} › ${passwordsTitle}`,
        aliases: ["password offer save autofill 비밀번호 저장 제안 자동완성"],
      }),
      makeItem({
        id: "browser-password-list",
        sectionId: "browser",
        label: passwordsTitle,
        path: `${browserLabel} › ${passwordsTitle}`,
        aliases: ["saved passwords vault account 저장된 비밀번호 계정 금고"],
      }),
      makeItem({
        id: "browser-password-never",
        sectionId: "browser",
        label: browserT("terminal.browser.passwords.neverTitle"),
        path: `${browserLabel} › ${passwordsTitle}`,
        aliases: ["never save password exception 비밀번호 저장 안 함 예외"],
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
        aliases: [t("settings.core.advanced.keywords"), "backend api route endpoint http sse gate catalog 고급 라우트 엔드포인트 카탈로그"],
      }),
    );
  }

  if (available.has("experiments")) {
    const experimentsLabel = coreLabel("experiments", t("settings.core.experiments.label"));
    const aiCardLabel = t("settings.experiments.aiCard");
    items.push(
      makeItem({
        id: "experiments-computer-use",
        sectionId: "experiments",
        label: t("settings.computerUse.title"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        aliases: [t("settings.core.experiments.keywords"), "computer use accessibility screen recording permission 컴퓨터 사용 권한 화면 기록 손쉬운 사용"],
      }),
      makeItem({
        id: "experiments-remote-preview",
        sectionId: "experiments",
        label: t("settings.computerUse.remotePreview"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        fallbackId: "experiments-computer-use",
        aliases: ["remote preview window share computer use 원격 기기 창 미리보기 공유"],
      }),
      makeItem({
        id: "experiments-command-board",
        sectionId: "experiments",
        label: t("settings.commandBoard.title"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        aliases: ["flow command board objectives board 목표 보드 플로우 보드"],
      }),
      makeItem({
        id: "experiments-the-world",
        sectionId: "experiments",
        label: t("settings.theWorld.title"),
        path: `${experimentsLabel} › ${aiCardLabel}`,
        aliases: ["the world 3d village meadow 더 월드 초원 마을"],
      }),
    );
    if (hasCompanion) {
      items.push(
        makeItem({
          id: "experiments-desktop-companion",
          sectionId: "experiments",
          label: t("settings.desktopCompanion.title"),
          path: `${experimentsLabel} › ${aiCardLabel}`,
          aliases: ["desktop companion overlay shortcut 데스크톱 컴패니언 오버레이 단축키"],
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
          aliases: plugin.entries,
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
        aliases: ["archive retention auto delete days 보관함 자동 정리 삭제 주기 일수"],
      }),
      makeItem({
        id: "archive-search",
        sectionId: "archive",
        label: t("archive.search"),
        path: archiveLabel,
        aliases: ["archive search filter restore delete purge 보관함 검색 필터 복원 영구 삭제"],
      }),
    );
  }

  // 그 밖의 동적 플러그인 섹션도 빠짐없이 검색 대상에 올린다.
  for (const plugin of pluginSections) {
    if (plugin.group === "experiments" || plugin.id === GATEWAY_SECTION_ID || !available.has(plugin.id)) continue;
    items.push(
      makeItem({
        id: `plugin-${plugin.id}`,
        sectionId: plugin.id,
        label: plugin.sectionTitle,
        path: plugin.pluginLabel,
        aliases: plugin.entries,
      }),
    );
  }

  return items;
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
    const lowerLabel = item.label.toLowerCase();
    const score = lowerLabel.startsWith(full)
      ? 3
      : lowerLabel.includes(full)
        ? 2
        : item.path.toLowerCase().includes(full)
          ? 1
          : 0;
    scored.push({ item, score });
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
 * `data-settings-item` 속성으로 대상을 먼저 찾고, 없으면 `fallbackId`나 기존 섹션 앵커로 내려간다.
 * 대상이 닫힌 `<details>` 안에 있으면 즉시 펼쳐 가시화한다.
 */
export function resolveSettingsItemElement(
  root: HTMLElement,
  request: SettingsRevealRequest,
): HTMLElement | null {
  const byId = root.querySelector<HTMLElement>(`[data-settings-item="${escapeAttrValue(request.itemId)}"]`);
  const byFallbackId = !byId && request.fallbackId
    ? root.querySelector<HTMLElement>(`[data-settings-item="${escapeAttrValue(request.fallbackId)}"]`)
    : null;
  let target = byId ?? byFallbackId;
  if (!target) {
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
