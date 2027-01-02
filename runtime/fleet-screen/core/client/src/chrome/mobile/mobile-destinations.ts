import { getViewedCommodoreId } from "../../integration/viewed-theater.js";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { RailEntryAttentionItem } from "../../../../../features/workbench/shared/rail.js";

import { useAllObjectiveUseRequests, type ObjectiveUseRequest } from "../../../../../features/computer-use/client/computer-screen-share.js";
import { resolveObjectiveActivity } from "../../../../../features/execution/client/objective-activity.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { approvalItems, approvalTick, subscribeApprovals } from "../../../../../features/execution/client/approval/store.js";
import { objectiveRecordClusterId } from "../../integration/feature-registry-context.js";
import type { ObjectiveRecord, ConsoleState } from "../../integration/types.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useRailEntries, type RailEntryBinding } from "../pane/pane-registry.js";
import { useFleetCommodores, useFleetConsoleStates } from "./mobile-fleet.js";

/**
 * 폰 홈(사령관 목록·바로가기 시트·「확인 필요」)은 화면이 명시한 사령관, 없으면 기기에 기억한 선택을 쓴다.
 * 데스크톱처럼 아무도 고르지 않았으면 사령관 없음이다 — 목록 순서로 수신자를 정하지 않는다.
 */
export function mobileHomeCommodoreId(): string | null {
  return getViewedCommodoreId();
}

/**
 * 홈 바로가기 시트가 목적지로 올리는 플러그인 엔트리 — `RailEntryDescriptor.mobile.destination`을 선언하고 `shown`이 허락한 것을 order 순으로.
 * 순수 계산이다 — 화면은 `useMobileDestinationBindings`로 `shown`의 갱신을 구독한다.
 */
export function mobileDestinationBindings(bindings: readonly RailEntryBinding[], commodoreId: string | null): readonly RailEntryBinding[] {
  return bindings
    .map((binding, index) => ({ binding, index, order: binding.entry.mobile?.destination?.order }))
    .filter((item): item is { binding: RailEntryBinding; index: number; order: number } => item.order !== undefined && destinationShown(item.binding, commodoreId))
    .sort((left, right) => left.order - right.order || left.index - right.index)
    .map((item) => item.binding);
}

/**
 * 「확인 필요」의 플러그인 행을 누를 때 호스트가 먼저 그 엔트리의 목적지로 옮길지 — 대화 탭을 선언한 엔트리는 행의 `open`이 착지(그 대화의 탭 또는
 * 목적지 화면)를 정하므로 먼저 옮기지 않는다(`RailEntryAttentionItem.open`).
 */
export function attentionMovesFirst(bindings: readonly RailEntryBinding[], entryId: string): boolean {
  return bindings.find((binding) => binding.entry.id === entryId)?.entry.mobile?.conversationPane === undefined;
}

function destinationShown(binding: RailEntryBinding, commodoreId: string | null): boolean {
  return binding.entry.mobile?.destination?.shown?.get(commodoreId) !== false;
}

/** `mobileDestinationBindings`를 읽되, 엔트리가 `shown.subscribe`로 알리는 변화(실험 기능·사령관)에 맞춰 다시 그린다. `commodoreId`는 지금 화면이 가리키는 사령관이다. */
export function useMobileDestinationBindings(bindings: readonly RailEntryBinding[], commodoreId: string | null): readonly RailEntryBinding[] {
  const key = useSyncExternalStore(
    (listener) => {
      const disposers = bindings.flatMap((binding) => binding.entry.mobile?.destination?.shown ? [binding.entry.mobile.destination.shown.subscribe(listener)] : []);
      return () => { for (const dispose of disposers) dispose(); };
    },
    () => shownVersion(bindings, commodoreId),
    () => shownVersion(bindings, commodoreId),
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- key는 shown 상태가 바뀌었다는 신호다.
  return useMemo(() => mobileDestinationBindings(bindings, commodoreId), [bindings, commodoreId, key]);
}

function shownVersion(bindings: readonly RailEntryBinding[], commodoreId: string | null): string {
  return bindings.map((binding) => binding.entry.mobile?.destination?.shown ? `${binding.entry.id}:${binding.entry.mobile.destination.shown.get(commodoreId) ? 1 : 0}` : "").join("|");
}

// ── 확인 필요 ────────────────────────────────────────────────────────────

/** 행마다 그 일이 있는 머신을 든다. 답과 이동은 그 머신으로 간다. */
export type MobileAttentionRow = { readonly key: string; readonly server: ServerStore | null } & (
  | { readonly kind: "objectiveRecord"; readonly objectiveRecord: ObjectiveRecord; readonly request?: ObjectiveUseRequest }
  | { readonly kind: "plugin"; readonly entryId: string; readonly item: RailEntryAttentionItem; readonly clusterId?: string }
  | { readonly kind: "approval"; readonly title: string; readonly detail: string; readonly expiresAt?: number }
);

/**
 * 「확인 필요」의 행: 함대의 모든 머신에서 사람을 기다리는 Objective(허용 요청·질문·권한은 모두 활동 `awaiting`으로 모인다)과
 * 플러그인이 `attention.items`로 올린 일. 플러그인 항목의 갱신은 각 엔트리의 `attention.subscribe`를 따른다.
 * `commodoreId`를 주면 그 사령관이 소유한 것만 모은다. 플러그인에는 사령관 UUID를 문맥으로 넘긴다.
 */
export function useMobileAttention(commodoreId?: string): readonly MobileAttentionRow[] {
  const bindings = useRailEntries();
  const locale = useConsoleLocale();
  const t = useT();
  const states = useFleetConsoleStates();
  const commodores = useFleetCommodores();
  const useRequests = useAllObjectiveUseRequests();
  const approvalVersion = useSyncExternalStore(subscribeApprovals, approvalTick, approvalTick);
  const scope = useMemo(
    () => commodores.filter(({ item }) => commodoreId === undefined || item.commodoreId === commodoreId),
    [commodoreId, commodores],
  );
  const version = () => [null, ...scope.map(({ item }) => item.commodoreId)].map((id) => attentionVersion(bindings, id, locale)).join("||");
  // 엔트리마다 구독을 모아 하나의 틱으로 묶는다 — 갱신 신호가 오면 아래 스냅샷을 다시 읽는다.
  const tick = useSyncExternalStore(
    (listener) => {
      const disposers = bindings.flatMap((binding) => binding.entry.attention ? [binding.entry.attention.subscribe(listener)] : []);
      return () => { for (const dispose of disposers) dispose(); };
    },
    version,
    version,
  );
  return useMemo(() => {
    // 허용 요청이 걸린 Objective이 먼저(남은 시간이 짧은 순), 그다음 그 밖의 입력 대기.
    const requested: { readonly server: ServerStore; readonly objectiveRecord: ObjectiveRecord; readonly request: ObjectiveUseRequest }[] = [];
    const waiting: { readonly server: ServerStore; readonly objectiveRecord: ObjectiveRecord }[] = [];
    for (const { server, value: state } of states) {
      for (const objectiveRecord of state.objectiveRecords) {
        if (commodoreId !== undefined && objectiveRecord.commodoreId !== commodoreId) continue;
        const request = useRequests.filter((item) => item.objectiveId === objectiveRecord.id).sort((a, b) => a.expiresAt - b.expiresAt)[0];
        if (request) requested.push({ server, objectiveRecord, request });
        else if (resolveObjectiveActivity(objectiveRecord, state.objectiveRecordRuntime) === "awaiting") waiting.push({ server, objectiveRecord });
      }
    }
    requested.sort((a, b) => a.request.expiresAt - b.request.expiresAt);
    const rows: MobileAttentionRow[] = [
      ...requested.map(({ server, objectiveRecord, request }): MobileAttentionRow => ({ kind: "objectiveRecord", key: `op:${objectiveRecord.id}`, server, objectiveRecord, request })),
      ...waiting.map(({ server, objectiveRecord }): MobileAttentionRow => ({ kind: "objectiveRecord", key: `op:${objectiveRecord.id}`, server, objectiveRecord })),
      ...states.flatMap(({ server, value }) => approvalAttentionRows(t, server, value, commodoreId)),
    ];
    const seenKeys = new Set<string>();
    for (const binding of bindings) {
      const attention = binding.entry.attention;
      if (!attention) continue;
      for (const { server, item: commodore } of scope) {
        for (const item of attention.items?.(commodore.commodoreId, locale) ?? []) {
          const key = `plugin:${binding.entry.id}:${item.id}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const clusterId = item.clusterId !== undefined && binding.pluginId !== undefined ? objectiveRecordClusterId(binding.pluginId, item.clusterId) : undefined;
          rows.push({ kind: "plugin", key, server, entryId: binding.entry.id, item, clusterId });
        }
      }
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tick는 플러그인 상태 변화를 알리는 신호다.
  }, [approvalVersion, bindings, commodoreId, locale, scope, states, t, tick, useRequests]);
}

function approvalAttentionRows(t: (key: "approval.computerTitle" | "approval.descTitle" | "approval.until") => string, server: ServerStore, state: ConsoleState, commodoreId: string | undefined): MobileAttentionRow[] {
  const rows: MobileAttentionRow[] = [];
  for (const item of approvalItems(server)) {
    if (item.type === "computer.use") {
      const objectiveId = typeof item.payload.objectiveId === "string" ? item.payload.objectiveId : "";
      const record = state.objectiveRecords.find((entry) => entry.id === objectiveId);
      if (commodoreId !== undefined && record?.commodoreId !== commodoreId) continue;
      rows.push({ kind: "approval", key: `approval:${item.id}`, server, title: t("approval.computerTitle"), detail: t("approval.until"), ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}) });
    } else {
      const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : "";
      if (commodoreId !== undefined && targetId !== commodoreId) continue;
      rows.push({ kind: "approval", key: `approval:${item.id}`, server, title: t("approval.descTitle"), detail: t("approval.until") });
    }
  }
  return rows;
}

/** 플러그인이 올린 수와 행(제목·사유까지)을 한 문자열로 접는다 — 스냅샷이 값이라 같은 상태면 다시 그리지 않는다. */
function attentionVersion(bindings: readonly RailEntryBinding[], commodoreId: string | null, locale: ConsoleLocale): string {
  return bindings.map((binding) => {
    const attention = binding.entry.attention;
    if (!attention) return "";
    const items = attention.items?.(commodoreId, locale).map((item) => `${item.id}\u0001${item.title}\u0001${item.reason}\u0001${item.clusterId ?? ""}`).join("\u0002") ?? "";
    return `${binding.entry.id}:${attention.count(commodoreId)}:${items}`;
  }).join("|");
}

/** 엔트리 아이콘 — 플러그인이 모바일용을 따로 주면 그것, 아니면 레일 아이콘이다(함수형이면 불러서 노드로). */
export function renderEntryIcon(icon: ReactNode | (() => ReactNode)): ReactNode {
  return typeof icon === "function" ? icon() : icon;
}

/** 플러그인 「확인 필요」 항목의 머리 — 항목은 원천 Objective을 싣지 않으므로 그 항목이 온 목적지의 아이콘으로 출처를 말한다. */
export function entryIconOf(bindings: readonly RailEntryBinding[], entryId: string): ReactNode {
  const entry = bindings.find((binding) => binding.entry.id === entryId)?.entry;
  return entry ? renderEntryIcon(entry.mobile?.icon ?? entry.icon) : null;
}
