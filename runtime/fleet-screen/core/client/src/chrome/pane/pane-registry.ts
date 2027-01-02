import { useMemo } from "react";

import type { PaneDescriptor } from "../../../../../features/workbench/shared/pane.js";
import type { RailEntryDescriptor } from "../../../../../features/workbench/shared/rail.js";

import { useFeatureRegistry, type ResolvedRailEntry } from "../../integration/feature-registry-context.js";
import { useConversationObjectiveTabPanels, type ConversationObjectiveTab } from "../rail/objective-tabs.js";
import { settingsPanes, settingsRailEntry } from "../../../../../features/settings/client/settings-pane.js";

/** 레일 엔트리와 그 엔트리가 세우는 페인의 묶음. */
export interface RailEntryBinding {
  readonly entry: RailEntryDescriptor;
  /** 등록 주체의 기능 id — 엔트리가 참조하는 지역 기여를 같은 이름공간에서 찾는다. */
  readonly pluginId?: string;
  readonly panes: readonly PaneDescriptor[];
}

/** 엔트리의 본문 — 폭 기본값도 이 페인이 말한다. */
export function primaryPaneOf(binding: RailEntryBinding | null): PaneDescriptor | null {
  return binding?.panes.find((pane) => pane.role === "primary") ?? binding?.panes[0] ?? null;
}

/** Theater Inbox 탭 하나를 엔트리+페인 한 쌍으로 편다. */
function bindTab(tab: ConversationObjectiveTab): RailEntryBinding {
  return {
    entry: { id: tab.id, title: tab.title, icon: null, panes: [tab.id] },
    panes: [{ id: tab.id, role: "primary", render: tab.render }],
  };
}

/**
 * 등록된 엔트리와 페인을 묶는다. 엔트리가 이름으로 가리킨 페인이 없으면 그
 * 엔트리는 아무것도 세우지 못하므로, 조용히 빈 표면을 여는 대신 목록에서 뺀다.
 */
function bindEntries(
  entries: readonly ResolvedRailEntry[],
  panes: readonly PaneDescriptor[],
): readonly RailEntryBinding[] {
  const byId = new Map(panes.map((pane) => [pane.id, pane]));
  const bound: RailEntryBinding[] = [];

  for (const entry of entries) {
    const wanted = entry.panes ?? [];
    const resolved = wanted.map((id) => byId.get(id)).filter((pane): pane is PaneDescriptor => pane !== undefined);
    if (wanted.length > 0 && resolved.length === 0) {
      console.warn(`[fleet-console] rail entry "${entry.id}" names no registered pane; skipping.`);
      continue;
    }
    bound.push({ entry, pluginId: entry.pluginId, panes: resolved });
  }

  return bound;
}

// 설정은 콘솔 크롬의 일부라 기능 레지스트리를 거치지 않는다.
const SETTINGS_BINDINGS = bindEntries([settingsRailEntry], settingsPanes);

export function useRailEntries(): readonly RailEntryBinding[] {
  const registry = useFeatureRegistry();
  // 테스트 대역처럼 일부만 채운 레지스트리도 레일 전체를 죽이지 않는다.
  const railEntries = registry.railEntries ?? [];
  const panes = registry.panes ?? [];
  // 대화 중심 화면이 서 있는 동안만 비어 있지 않다.
  const tabs = useConversationObjectiveTabPanels();
  return useMemo(() => [
    ...SETTINGS_BINDINGS,
    ...tabs.map(bindTab),
    ...bindEntries(railEntries, panes).filter((binding) => binding.entry.id !== settingsRailEntry.id),
  ], [panes, railEntries, tabs]);
}

/** 검색 결과가 직접 이동하는 엔트리는 열 패널도, 레일 버튼도 없다. */
export function isSearchOnlyEntry({ entry, panes }: RailEntryBinding): boolean {
  return entry.search !== undefined && panes.length === 0;
}

/** 데스크톱 커맨드 팔레트 대상 레일 패널 — 모바일 전용(`mobile.desktop === false`) 패널은 검색 전용이 아닌 한 뺀다. */
export function isDesktopPaletteRailBinding(binding: RailEntryBinding): boolean {
  return (binding.entry.mobile?.desktop !== false || isSearchOnlyEntry(binding))
    && (binding.panes.length > 0 || binding.entry.search !== undefined);
}

export function useDesktopRailEntries(): readonly RailEntryBinding[] {
  const bindings = useRailEntries();
  return useMemo(() => bindings.filter((binding) => binding.entry.mobile?.desktop !== false && !isSearchOnlyEntry(binding)), [bindings]);
}
