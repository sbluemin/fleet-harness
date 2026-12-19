import type { ComposerToolReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { ComposerPluginIcon, ComposerRefIcon } from "../../execution/client/composer-primitives/inline-ref-icons.js";
import type { composerT } from "../../execution/client/composer-primitives/messages.js";
import type { ComposerInlineRef, ComposerRefIconKey } from "../../execution/client/composer-primitives/rich-editor-model.js";
import type { UnifiedDeckItem, UnifiedDeckSection } from "../../execution/client/composer-primitives/unified-deck.js";
import type { ComposerTools } from "./composer-tools.js";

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

/** 파비콘은 목록에만 쓰고, 선택은 편집기의 토큰 삽입 경로만 거친다. */
export function composerToolItems(
  tools: ComposerTools,
  t: ReturnType<typeof composerT>,
  taken: ReadonlySet<string>,
  full: boolean,
  pick: (ref: ComposerInlineRef) => void,
): { readonly plugins: UnifiedDeckItem[]; readonly tabs: UnifiedDeckSection[] } {
  const browser = t("composer.deck.browser");
  const item = (ref: ComposerToolReference, label: string, desc: string, reason: string | null, favicon?: string): UnifiedDeckItem => {
    const inline = inlineToolRef(ref, label);
    const id = `${ref.kind}:${ref.id}`;
    const checked = taken.has(id);
    const detail = reason ?? desc;
    return {
      id, label, desc: detail,
      title: `${label} · ${detail}`,
      searchText: ref.kind === "tab"
        ? "tab 탭"
        : ref.id === "browser"
          ? "fleetbrowser 플릿브라우저"
          : ref.id === "chrome"
            ? "fleetchrome 플릿크롬 chrome 크롬"
            : "fleetcomputer 플릿컴퓨터",
      tone: inline.tone,
      icon: ref.kind === "tab" ? <ComposerPluginIcon iconUrl={favicon} fallback="browser" /> : <ComposerRefIcon name={inline.iconKey} />,
      disabled: !!reason || full || checked,
      checked,
      onSelect: () => pick(inline),
    };
  };
  const plugins = [
    item({ kind: "tool", id: "browser" }, browser, t("composer.deck.browserDesc"), tools.browser.disabledReason),
    ...(tools.chrome.connected
      ? [item({ kind: "tool", id: "chrome" }, t("composer.deck.chrome"), t("composer.deck.chromeDesc"), null)]
      : []),
    item({ kind: "tool", id: "computer" }, t("composer.deck.computer"), t("composer.deck.computerDesc"), tools.computer.disabledReason),
  ];
  const tabs = tools.tabs.map((tab) => item(
    { kind: "tab", id: tab.id }, tab.title, tab.domain ? `${tab.domain} · ${browser}` : browser,
    tools.browser.disabledReason, tab.faviconUrl,
  ));
  return { plugins, tabs: tabs.length ? [{ id: "tabs", title: t("composer.deck.section.tabs"), items: tabs }] : [] };
}
