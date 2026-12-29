import { createContext, useContext } from "react";
import type { ServerStore } from "../runtime/server-store.js";
import type { ConsoleClientCapabilities } from "./client-capabilities.js";
import type { createObjectivesClient } from "../../../../features/objectives/client/index.js";
import type { CommodoreClientHost } from "../../../../features/commodore/shared/contracts/client.js";
import type { ExpandedSurfaceDescriptor } from "../../../../features/workspace/shared/expanded-surface.js";
import type { FloatingWidgetDescriptor } from "../../../../features/workspace/shared/floating.js";
import type { NotificationKindDescriptor } from "../../../../features/execution/shared/notifications.js";
import type { ArchiveSectionDescriptor } from "../../../../features/execution/shared/archive-surfaces.js";
import type {
  ObjectiveCaptionContribution,
  TheaterContribution,
  CommandBandEntryDescriptor,
  SidebarFooterEntryDescriptor,
  ComposerTopEntryDescriptor,
  SidebarTopEntryDescriptor,
  StageViewDescriptor,
  PersistentComponentDescriptor,
} from "../../../../features/workspace/shared/surface-contracts.js";
import type { ObjectiveCluster, ObjectiveClusterSource } from "../../../../features/objectives/shared/objective-clusters.js";
import type { ObjectiveKindDescriptor } from "../../../../features/execution/shared/client-contract.js";
import type { ClientFeatureDescriptor } from "../../../../features/workspace/shared/feature-surfaces.js";
import type { ConversationSurfaceDescriptor } from "../../../../features/workspace/shared/conversation-surfaces.js";
import type { PaneDescriptor } from "../../../../features/workspace/shared/pane.js";
import type { RailEntryDescriptor, RailPanelDescriptor } from "../../../../features/workspace/shared/rail.js";
import type { SettingsSectionDescriptor } from "../../../../features/settings/shared/types.js";
import type { TheaterInboxSectionDescriptor } from "../../../../features/workspace/shared/theater-inbox.js";
import type { TheWorldClient } from "../../../../features/the-world/client/index.js";

/** 레지스트리가 읽은 플러그인 대화 — 그 대화를 낸 플러그인 id 를 함께 쥔다. */
export type ResolvedConversationSurface = ConversationSurfaceDescriptor & { readonly pluginId?: string | undefined };
/** 레일 엔트리를 등록한 주체 — 엔트리 id와 플러그인 id는 서로 다른 이름이다. */
export type ResolvedRailEntry = RailEntryDescriptor & { readonly pluginId?: string };

/** 플러그인이 선언한 묶음 id를 호스트 색인의 정준 id로 바꾼다. */
export function objectiveRecordClusterId(pluginId: string, localClusterId: string): string {
  return `${pluginId}:${localClusterId}`;
}

/** 대화가 대신하는 Theater Inbox 섹션의 정준 id — 대화를 낸 플러그인의 섹션 id 에 `<pluginId>:` 를 붙인다. */
export function conversationSurfaceInboxSectionId(surface: ResolvedConversationSurface, localSectionId: string): string {
  return surface.pluginId ? `${surface.pluginId}:${localSectionId}` : localSectionId;
}

export interface FeatureRegistry {
  readonly objectives: ReturnType<typeof createObjectivesClient>;
  readonly theWorld: TheWorldClient;
  install(deps: ConsoleClientCapabilities): () => void;
  readonly commodore: CommodoreClientHost;
  readonly providers: readonly ClientFeatureDescriptor[];
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly settingsSections: readonly SettingsSectionDescriptor[];
  readonly notificationKinds: readonly NotificationKindDescriptor[];
  readonly railPanels: readonly RailPanelDescriptor[];
  readonly railEntries: readonly ResolvedRailEntry[];
  readonly panes: readonly PaneDescriptor[];
  readonly persistentComponents: readonly PersistentComponentDescriptor[];
  /**
   * 대화 중심 화면의 가운데 칸에 서는 플러그인 대화 — id 는 플러그인이 준 그대로다(`ctx.conversation.open` 이 부르는 이름).
   * `pluginId` 는 그 대화가 대신하는 Theater Inbox 섹션의 정준 id(`<pluginId>:<id>`)를 맞추는 데 쓴다.
   */
  readonly conversationSurfaces: readonly ResolvedConversationSurface[];
  readonly floatingWidgets: readonly FloatingWidgetDescriptor[];
  readonly commandBandEntries: readonly CommandBandEntryDescriptor[];
  readonly sidebarTopEntries: readonly SidebarTopEntryDescriptor[];
  readonly stageViews: readonly StageViewDescriptor[];
  readonly sidebarFooterEntries: readonly SidebarFooterEntryDescriptor[];
  readonly composerTopEntries: readonly ComposerTopEntryDescriptor[];
  readonly expandedSurfaces: readonly ExpandedSurfaceDescriptor[];
  readonly objectiveRecordCaptionContributions: readonly ObjectiveCaptionContribution[];
  /** Theater 머리 표식·머리 아래 줄·동작(우클릭) 메뉴 항목 — id 는 `<pluginId>:<id>` 로 붙어 있다. */
  readonly theaterContributions: readonly TheaterContribution[];
  /** Theater Inbox 의 플러그인 섹션 — id 는 `<pluginId>:<id>` 로 붙어 있다. 호스트의 「Theater 설정」은 여기에 없다. */
  readonly theaterInboxSections: readonly TheaterInboxSectionDescriptor[];
  /** 모든 플러그인의 묶음을 한 원천으로 — id 는 `<pluginId>:<id>` 로 붙어 있다. */
  readonly objectiveRecordClusters: ObjectiveClusterSource;
  /** 보관함 시트의 플러그인 칸 — id 는 `<pluginId>:<id>` 로 붙어 있다. */
  readonly archiveSections: readonly ArchiveSectionDescriptor[];
}

const NO_CLUSTERS: readonly ObjectiveCluster[] = [];
const EMPTY_CLUSTER_SOURCE: ObjectiveClusterSource = {
  subscribe: () => () => undefined,
  get: () => NO_CLUSTERS,
};

/**
 * 여러 플러그인의 묶음 원천을 하나로. 어느 원천도 참조가 바뀌지 않았으면 합친 배열도 같은 참조를 돌려준다 —
 * 사이드바·대화 화면이 useSyncExternalStore 로 읽으므로 참조가 흔들리면 매 사건마다 다시 그린다.
 */
export function combineClusterSources(
  sources: readonly { readonly pluginId: string; readonly source: ObjectiveClusterSource }[],
): ObjectiveClusterSource {
  if (sources.length === 0) return EMPTY_CLUSTER_SOURCE;
  // 다른 묶음이 바뀌어도 같은 공급자의 같은 묶음은 호스트 id를 붙인 뒤에도 참조를 유지한다.
  const scoped = sources.map(() => new WeakMap<ObjectiveCluster, ObjectiveCluster>());
  // 서버마다 따로 기억한다. 더 월드가 여러 머신의 묶음을 번갈아 읽어도 서로의 결과를 밀어내지 않는다.
  type Memo = { seen: readonly (readonly ObjectiveCluster[])[]; combined: readonly ObjectiveCluster[] };
  const createMemo = (): Memo => ({ seen: [], combined: NO_CLUSTERS });
  const active = createMemo();
  const byServer = new WeakMap<ServerStore, Memo>();
  return {
    subscribe: (listener, server) => {
      const offs = sources.map(({ source }) => {
        try { return source.subscribe(listener, server); } catch { return () => undefined; }
      });
      return () => { for (const off of offs) off(); };
    },
    get: (server) => {
      let memo = server ? byServer.get(server) : active;
      if (!memo) byServer.set(server!, memo = createMemo());
      const { seen } = memo;
      const current = sources.map(({ source }) => {
        try { return source.get(server); } catch { return NO_CLUSTERS; }
      });
      if (current.length === seen.length && current.every((list, index) => list === seen[index])) return memo.combined;
      memo.seen = current;
      memo.combined = current.flatMap((list, index) => list.map((cluster) => {
        const cache = scoped[index]!;
        const hit = cache.get(cluster);
        if (hit) return hit;
        const named = { ...cluster, id: objectiveRecordClusterId(sources[index]!.pluginId, cluster.id) };
        cache.set(cluster, named);
        return named;
      }));
      return memo.combined;
    },
  };
}

/**
 * 공급자(`FeatureRegistryProvider`) 없이 단독 렌더되는 단위 시험용 빈 레지스트리 계약.
 * 실제 앱은 `mount-screen.tsx`가 조합한 `FeatureRegistry`를 명시적으로 공급한다.
 */
const UNBOUND_FEATURE_REGISTRY: FeatureRegistry = {
  objectives: undefined as unknown as ReturnType<typeof createObjectivesClient>,
  theWorld: undefined as unknown as TheWorldClient,
  install: () => () => undefined,
  commodore: undefined as unknown as CommodoreClientHost,
  providers: [],
  objectiveRecordKinds: [],
  settingsSections: [],
  notificationKinds: [],
  railPanels: [],
  railEntries: [],
  panes: [],
  persistentComponents: [],
  conversationSurfaces: [],
  floatingWidgets: [],
  commandBandEntries: [],
  sidebarTopEntries: [],
  stageViews: [],
  sidebarFooterEntries: [],
  composerTopEntries: [],
  expandedSurfaces: [],
  objectiveRecordCaptionContributions: [],
  theaterContributions: [],
  theaterInboxSections: [],
  objectiveRecordClusters: EMPTY_CLUSTER_SOURCE,
  archiveSections: [],
};

// 호스트 조합 루트(`mount-screen.tsx`)가 완성된 레지스트리를 명시적으로 주입한다.
// 기능·크롬 소비자는 조합 모듈(`feature-registry.ts`) 대신 이 리프 컨텍스트 모듈을 읽어 순환을 끊는다.
const FeatureRegistryContext = createContext<FeatureRegistry | null>(null);

export const FeatureRegistryProvider = FeatureRegistryContext.Provider;

/**
 * 콘솔 전체를 조합하지 않는 창(컴패니언)이 실제로 쓰는 것만 채운 레지스트리.
 * 이 창도 반드시 공급해야 한다. 빠뜨리면 목표 목록과 상태가 오류 없이 비어 보인다.
 */
export function partialFeatureRegistry(parts: Partial<FeatureRegistry>): FeatureRegistry {
  return { ...UNBOUND_FEATURE_REGISTRY, ...parts };
}

export function useProvidedFeatureRegistry(): FeatureRegistry | null {
  return useContext(FeatureRegistryContext);
}

export function useFeatureRegistry(): FeatureRegistry {
  return useContext(FeatureRegistryContext) ?? UNBOUND_FEATURE_REGISTRY;
}
