import { useEffect, useMemo } from "react";
import {
  admiralSessionPlugins,
  objectiveSessionPlugins,
  pluginIconPath,
  splitPluginId,
  type PluginCatalogEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { pluginRefTone } from "../../execution/client/composer-primitives/inline-ref-icons.js";
import type { ComposerRefTone } from "../../execution/client/composer-primitives/rich-editor-model.js";
import { useGlobalPlugins } from "./global-plugins.js";
import { loadPluginCatalog, resolvePluginMediaUrl, usePluginCatalog } from "./commodore-plugins.js";

export interface InstalledComposerPlugin {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly iconUrl?: string;
  readonly tone: ComposerRefTone;
}

/**
 * 컴포저 `@` 플러그인 섹션에 노출할 실제 전역 설치 플러그인 목록.
 *
 * - 사령관·태스크포스(`scope: "global"`): `globalPlugins.plugins`
 * - 지휘관(`scope: "objective"`): `objectiveSessionPlugins(plugins, objectiveExcluded)`
 * - 제독(`scope: "admiral"`): `admiralSessionPlugins(plugins, admiralExcluded)`
 * - 미설치/가짜 플러그인은 절대 포함하지 않는다.
 * - 카탈로그에 `icon: true` 가 있으면 `pluginIconPath(id)` 16px 아이콘을 싣고, 없으면 SVG 폴백을 쓴다.
 */
export function useInstalledComposerPlugins(
  scope: "global" | "objective" | "admiral",
  active: boolean,
): readonly InstalledComposerPlugin[] {
  const global = useGlobalPlugins();
  const catalog = usePluginCatalog();
  const server = useOptionalActiveServerStore() ?? undefined;

  const installedIds = useMemo((): readonly string[] => {
    const view = global.view;
    if (!view || view.plugins.length === 0) return [];
    if (scope === "objective") return objectiveSessionPlugins(view.plugins, view.objectiveExcluded);
    if (scope === "admiral") return admiralSessionPlugins(view.plugins, view.admiralExcluded);
    return view.plugins;
  }, [global.view, scope]);

  // `@` 덱이 열리고 설치된 플러그인이 있을 때만 카탈로그(표시명·설명·아이콘 여부)를 지연 로드한다.
  useEffect(() => {
    if (!active || installedIds.length === 0 || catalog.view !== null) return;
    void loadPluginCatalog(false, server);
  }, [active, installedIds.length, catalog.view, server]);

  return useMemo((): readonly InstalledComposerPlugin[] => {
    if (installedIds.length === 0) return [];
    const byId = new Map<string, PluginCatalogEntry>();
    for (const entry of catalog.view?.plugins ?? []) {
      byId.set(entry.id, entry);
    }
    return installedIds.map((id) => {
      const entry = byId.get(id);
      const { plugin, marketplace } = splitPluginId(id);
      const label = entry?.displayName?.trim() || entry?.name?.trim() || plugin || id;
      const description = entry?.description?.trim() || marketplace || "";
      const iconUrl = entry?.icon ? resolvePluginMediaUrl(pluginIconPath(id), server) : undefined;
      return {
        id,
        label,
        description,
        ...(iconUrl ? { iconUrl } : {}),
        tone: pluginRefTone(id),
      };
    });
  }, [installedIds, catalog.view, server]);
}

/** 말풍선·정적 토큰 렌더링에서 플러그인 id 의 아이콘 URL 을 조회한다(카탈로그가 로드된 경우). */
export function useComposerPluginIconUrl(pluginId: string | null): string | undefined {
  const catalog = usePluginCatalog();
  const server = useOptionalActiveServerStore() ?? undefined;
  return useMemo(() => {
    if (!pluginId) return undefined;
    const entry = catalog.view?.plugins.find((candidate) => candidate.id === pluginId);
    return entry?.icon ? resolvePluginMediaUrl(pluginIconPath(pluginId), server) : undefined;
  }, [pluginId, catalog.view, server]);
}
