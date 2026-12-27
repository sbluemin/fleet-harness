import type { ComposerToolReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { ComposerPluginIcon, ComposerRefIcon } from "../../execution/client/composer-primitives/inline-ref-icons.js";
import type { composerT } from "../../execution/client/composer-primitives/messages.js";
import type { ComposerInlineRef, ComposerRefIconKey } from "../../execution/client/composer-primitives/rich-editor-model.js";
import type { UnifiedDeckItem, UnifiedDeckSection } from "../../execution/client/composer-primitives/unified-deck.js";
import type { ComposerBrowserTab, ComposerTools } from "./composer-tools.js";

export function inlineToolRef(ref: ComposerToolReference, label: string): ComposerInlineRef & { readonly iconKey: ComposerRefIconKey } {
  const computer = ref.kind === "tool" && ref.id === "computer";
  const chrome = ref.kind === "tool" && ref.id === "chrome";
  return {
    kind: ref.kind,
    id: ref.id,
    label,
    tone: computer ? "violet" : "blue",
    iconKey: computer ? "desktop" : chrome ? "chrome" : "browser",
  };
}

export function tabLabels(tab: ComposerBrowserTab, t: ReturnType<typeof composerT>) {
  const number = tab.disambiguator === undefined ? null : t("composer.deck.tabNumber", { n: String(tab.disambiguator) });
  const label = tab.alias ? `${tab.alias} · ${tab.title}` : tab.title;
  return { label, number, inline: number ? `${label} · ${number}` : label };
}

/** 파비콘은 목록에만 쓰고, 선택은 편집기의 토큰 삽입 경로만 거친다. */
export function composerToolItems(
  tools: ComposerTools,
  t: ReturnType<typeof composerT>,
  taken: ReadonlySet<string>,
  full: boolean,
  pick: (ref: ComposerInlineRef) => void,
): { readonly plugins: UnifiedDeckItem[]; readonly tabs: UnifiedDeckSection[] } {
  const browser = t("composer.deck.browser");
  const item = (
    ref: ComposerToolReference,
    label: string,
    desc: string,
    reason: string | null,
    options?: {
      readonly favicon?: string;
      readonly value?: string;
      readonly inlineLabel?: string;
      readonly draftDocumentId?: string;
      readonly extraSearch?: string;
    },
  ): UnifiedDeckItem => {
    const inline = inlineToolRef(ref, options?.inlineLabel ?? label);
    const id = `${ref.kind}:${ref.id}`;
    const checked = taken.has(id);
    const detail = reason ?? desc;
    const value = options?.value;
    const baseSearch = ref.kind === "tab"
      ? "tab 탭"
      : ref.id === "browser"
        ? "fleetbrowser 플릿브라우저"
        : ref.id === "chrome"
          ? "fleetchrome 플릿크롬 chrome 크롬"
          : "fleetcomputer 플릿컴퓨터";
    return {
      id, label, desc: detail,
      ...(value ? { value } : {}),
      title: [label, value, detail].filter(Boolean).join(" · "),
      ...(ref.kind === "tab" ? { ariaLabel: [label, value, detail].filter(Boolean).join(", ") } : {}),
      searchText: options?.extraSearch ? `${baseSearch} ${options.extraSearch}` : baseSearch,
      tone: inline.tone,
      icon: ref.kind === "tab" ? <ComposerPluginIcon iconUrl={options?.favicon} fallback="browser" /> : <ComposerRefIcon name={inline.iconKey} />,
      disabled: !!reason || full || checked,
      checked,
      onSelect: () => pick(options?.draftDocumentId ? { ...inline, draftDocumentId: options.draftDocumentId } : inline),
    };
  };
  const plugins = [
    item({ kind: "tool", id: "browser" }, browser, t("composer.deck.browserDesc"), tools.browser.disabledReason),
    ...(tools.chrome.connected
      ? [item({ kind: "tool", id: "chrome" }, t("composer.deck.chrome"), t("composer.deck.chromeDesc"), null)]
      : chromeSettingsItems(tools.chrome, t)),
    item({ kind: "tool", id: "computer" }, t("composer.deck.computer"), t("composer.deck.computerDesc"), tools.computer.disabledReason),
  ];
  const tabs = tools.tabs.map((tab) => {
    const { label, number: tabNumber, inline: inlineLabel } = tabLabels(tab, t);
    const currentTab = tab.active ? t("composer.deck.currentTab") : null;
    const working = tab.actor ? t("composer.deck.tabWorking") : null;
    const value = [currentTab, tabNumber, working, tab.actor].filter(Boolean).join(" · ") || undefined;
    const extraSearch = [
      tabNumber,
      tab.disambiguator !== undefined ? String(tab.disambiguator) : null,
      currentTab ? "current 현재" : null,
      working, tab.actor,
    ].filter(Boolean).join(" ");
    return item(
      { kind: "tab", id: tab.id },
      label,
      tab.domain ? `${tab.domain} · ${browser}` : browser,
      tools.browser.disabledReason,
      { favicon: tab.faviconUrl, value, inlineLabel, draftDocumentId: tab.documentId, extraSearch },
    );
  });
  return { plugins, tabs: tabs.length ? [{ id: "tabs", title: t("composer.deck.section.tabs"), items: tabs }] : [] };
}

/**
 * 끊겼거나 아직 연결하지 않은 플릿 크롬은 목록에서 사라지지 않는다 — 사유를 말하고, 고르면 칩 대신 설정 → 브라우저를 연다.
 * 이 Console 에 플릿 크롬 경로가 없으면(사유 없음) 줄을 세우지 않는다.
 */
function chromeSettingsItems(chrome: ComposerTools["chrome"], t: ReturnType<typeof composerT>): UnifiedDeckItem[] {
  const reason = chrome.disabledReason;
  if (reason === null) return [];
  const label = t("composer.deck.chrome");
  const inline = inlineToolRef({ kind: "tool", id: "chrome" }, label);
  return [{
    id: "tool:chrome",
    label,
    desc: reason,
    title: `${label} · ${reason}`,
    ariaLabel: t("composer.deck.chromeSettingsAria", { name: label, reason }),
    searchText: "fleetchrome 플릿크롬 chrome 크롬 settings 설정 reconnect 재연결",
    tone: inline.tone,
    icon: <ComposerRefIcon name={inline.iconKey} />,
    value: t("composer.deck.chromeSettings"),
    onSelect: chrome.openSettings,
  }];
}
