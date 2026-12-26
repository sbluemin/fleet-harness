import type { Translate } from "@fleet-console/i18n";
import type { ThemeId } from "../../../../core/client/src/integration/types.js";
import { selectConsoleTheme } from "../../../settings/client/sections.js";
import { ComposerRefIcon } from "./inline-ref-icons.js";
import type { ComposerMessageKey } from "./messages.js";
import type { UnifiedDeckItem } from "./unified-deck.js";

export function effortDescriptionKey(effort: string): "composer.deck.effort.low" | "composer.deck.effort.medium" | "composer.deck.effort.high" | "composer.deck.effort.xhigh" | "composer.deck.effort.max" | "composer.deck.effort.persistent" {
  switch (effort) {
    case "low": return "composer.deck.effort.low";
    case "medium": return "composer.deck.effort.medium";
    case "xhigh": return "composer.deck.effort.xhigh";
    case "persistent": return "composer.deck.effort.persistent";
    case "max": return "composer.deck.effort.max";
    default: return "composer.deck.effort.high";
  }
}

export function effortLabel(effort: string): string {
  switch (effort) {
    case "low": return "Low";
    case "medium": return "Medium";
    case "high": return "High";
    case "xhigh": return "XHigh";
    case "persistent": return "Persistent";
    case "max": return "Max";
    default: return effort;
  }
}

export function themeDeckItem(
  ct: Translate<ComposerMessageKey>,
  activeTheme: ThemeId,
  clearTriggerRange: () => void,
): UnifiedDeckItem {
  return {
    id: "set:theme",
    label: "/theme",
    searchText: "theme dark light",
    desc: ct("composer.deck.setting.theme"),
    value: activeTheme === "light" ? ct("composer.deck.setting.themeLight") : ct("composer.deck.setting.themeDark"),
    icon: <ComposerRefIcon name="sliders" />,
    children: [
      {
        id: "theme:dark",
        label: ct("composer.deck.setting.themeDark"),
        desc: ct("composer.deck.setting.themeDarkDesc"),
        icon: <ComposerRefIcon name="sliders" />,
        checked: activeTheme === "dark",
        onSelect: () => {
          clearTriggerRange();
          selectConsoleTheme("dark", activeTheme);
        },
      },
      {
        id: "theme:light",
        label: ct("composer.deck.setting.themeLight"),
        desc: ct("composer.deck.setting.themeLightDesc"),
        icon: <ComposerRefIcon name="sliders" />,
        checked: activeTheme === "light",
        onSelect: () => {
          clearTriggerRange();
          selectConsoleTheme("light", activeTheme);
        },
      },
    ],
  };
}
