import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { findAgentObjectiveKind } from "../../../../../features/execution/shared/objective-kind.js";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveKindDescriptor, ObjectiveRenderContext, ObjectiveRuntimeState } from "../../../../../features/execution/shared/client-contract.js";

import { useConsoleState } from "../../hooks/use-store.js";
import { fetchObjectiveRecords } from "../../integration/api.js";
import type { createHostCapabilities } from "../../integration/feature-capabilities.js";
import { hydrateServerObjectiveRecords, objectiveRecordsIncludingNested } from "../../integration/store.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import { useT } from "../../i18n/index.js";
import type { ConsoleState, ObjectiveGeometry, ObjectiveRecord } from "../../integration/types.js";
import { useFleetMachines } from "../../runtime/fleet.js";
import { MachineScope, useMachine } from "../../runtime/machine-scope.js";

export interface ObjectiveBodyConfig {
  readonly active: boolean;
  readonly mobileObjective?: ObjectiveRenderContext["mobileObjective"];
  readonly keyboardFocusRequestId?: number;
  readonly geometry: ObjectiveGeometry;
  readonly objectiveRecord: ObjectiveRecord;
  readonly theme: ConsoleTheme;
  readonly language: "en" | "ko";
  readonly zoom: number;
  readonly runtimeState: ObjectiveRuntimeState | null;
  /** Absent means live. Parked bodies force this off even when a slot later claims otherwise. */
  readonly bodyLive?: boolean;
  readonly onActivate: () => void;
  readonly onClose: () => void;
  readonly onGeometryChange: (geometry: ObjectiveGeometry) => void;
  /** Absent on a host without companion panels; a plugin reads that absence and offers none. */
  readonly onRequestCompanions?: (open: boolean) => void;
  readonly companionsOpen?: boolean;
  readonly hiddenCompanionPanelIds?: readonly string[];
  readonly onSetCompanionPanelVisible?: (companionPanelId: string, visible: boolean) => void;
}

interface PoolRegistry {
  readonly publish: (objectiveId: string, config: ObjectiveBodyConfig) => void;
  readonly attach: (
    objectiveId: string,
    slot: HTMLDivElement | null,
    lastVisibleSize?: ObjectiveBodySize,
    lastVisibleZoom?: number,
  ) => void;
}

interface ObjectiveBodySize {
  readonly width: number;
  readonly height: number;
}

const PoolRegistryContext = createContext<PoolRegistry | null>(null);

export function ObjectiveBodySlot({ objectiveId, config, className = "" }: {
  readonly objectiveId: string;
  readonly config: ObjectiveBodyConfig;
  readonly className?: string;
}) {
  const registry = useContext(PoolRegistryContext);
  if (!registry) throw new Error("ObjectiveBodySlot must be rendered inside ObjectiveBodyPool");
  const slotRef = useRef<HTMLDivElement | null>(null);
  const configRef = useRef(config);
  configRef.current = config;
  useLayoutEffect(() => {
    registry.publish(objectiveId, config);
  }, [config, objectiveId, registry]);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      slotRef.current = element;
      registry.attach(objectiveId, element);
      return;
    }
    const previous = slotRef.current;
    slotRef.current = null;
    const width = previous?.clientWidth ?? 0;
    const height = previous?.clientHeight ?? 0;
    registry.attach(
      objectiveId,
      null,
      width > 0 && height > 0 ? { width, height } : undefined,
      configRef.current.zoom,
    );
  }, [objectiveId, registry]);
  return <div className={className} ref={attach} data-objective-body-slot={objectiveId} />;
}

/**
 * 함대의 모든 머신의 대화 본문을 한곳에서 그린다. 본문마다 그 목표가 사는 머신으로 감싸므로, 다른 머신의 대화로 옮겨도
 * 슬롯에 서는 본문만 바뀐다. `children`은 다시 서지 않는다.
 */
export function ObjectiveBodyPool({ objectiveRecordKinds, defaultConfig, releaseParkedBodies, children }: {
  readonly releaseParkedBodies: boolean;
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly defaultConfig: (objectiveRecord: ObjectiveRecord, state: ConsoleState) => ObjectiveBodyConfig;
  readonly children: ReactNode;
}) {
  const machines = useFleetMachines();
  const configsRef = useRef(new Map<string, ObjectiveBodyConfig>());
  const slotsRef = useRef(new Map<string, HTMLDivElement>());
  const shownRef = useRef(new Set<string>());
  const lastVisibleSizesRef = useRef(new Map<string, ObjectiveBodySize>());
  const lastVisibleZoomsRef = useRef(new Map<string, number>());
  const [, setSlotRevision] = useState(0);
  const parkingRef = useRef<HTMLDivElement | null>(null);
  const attachParking = useCallback((element: HTMLDivElement | null) => {
    if (parkingRef.current === element) return;
    parkingRef.current = element;
    setSlotRevision((revision) => revision + 1);
  }, []);

  const registry = useMemo<PoolRegistry>(() => ({
    publish(objectiveId, config) {
      if (sameBodyConfig(configsRef.current.get(objectiveId), config)) return;
      configsRef.current.set(objectiveId, config);
      setSlotRevision((revision) => revision + 1);
    },
    attach(objectiveId, slot, lastVisibleSize, lastVisibleZoom) {
      const previous = slotsRef.current.get(objectiveId) ?? null;
      if (previous === slot) return;
      if (slot) {
        slotsRef.current.set(objectiveId, slot);
        shownRef.current.add(objectiveId);
      } else {
        slotsRef.current.delete(objectiveId);
        configsRef.current.delete(objectiveId);
        if (lastVisibleSize) lastVisibleSizesRef.current.set(objectiveId, lastVisibleSize);
        if (lastVisibleZoom !== undefined) lastVisibleZoomsRef.current.set(objectiveId, lastVisibleZoom);
      }
      setSlotRevision((revision) => revision + 1);
    },
  }), []);

  const stores: PoolStores = { configs: configsRef.current, slots: slotsRef.current, shown: shownRef.current, sizes: lastVisibleSizesRef.current, zooms: lastVisibleZoomsRef.current };
  return (
    <PoolRegistryContext.Provider value={registry}>
      {children}
      <div className="objective-body-parking" ref={attachParking} aria-hidden="true" inert>
        {machines.map((machine) => (
          <MachineScope key={machine.id} machine={machine}>
            <MachineBodies
              stores={stores}
              parking={parkingRef.current}
              objectiveRecordKinds={objectiveRecordKinds}
              defaultConfig={defaultConfig}
              releaseParkedBodies={releaseParkedBodies}
            />
          </MachineScope>
        ))}
      </div>
    </PoolRegistryContext.Provider>
  );
}

interface PoolStores {
  readonly configs: ReadonlyMap<string, ObjectiveBodyConfig>;
  readonly slots: ReadonlyMap<string, HTMLDivElement>;
  /** 한 번이라도 슬롯에 선 목표. */
  readonly shown: Set<string>;
  readonly sizes: Map<string, ObjectiveBodySize>;
  readonly zooms: Map<string, number>;
}

/** 한 머신의 목표 본문. 그 머신의 상태와 능력만 읽는다. */
function MachineBodies({ stores, parking, objectiveRecordKinds, defaultConfig, releaseParkedBodies }: {
  readonly stores: PoolStores;
  readonly parking: HTMLDivElement | null;
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly defaultConfig: (objectiveRecord: ObjectiveRecord, state: ConsoleState) => ObjectiveBodyConfig;
  readonly releaseParkedBodies: boolean;
}) {
  const state = useConsoleState();
  const machine = useMachine();
  const { configs, slots, shown, sizes, zooms } = stores;
  const capabilities = useHostCapabilities(() => {
    if (machine) void fetchObjectiveRecords(null, undefined, machine).then((records) => hydrateServerObjectiveRecords(machine, records)).catch(() => {});
  });
  const objectiveRecords = useMemo(() => objectiveRecordsIncludingNested(state), [state.objectiveRecords, state.nestedObjectiveRecords]); // eslint-disable-line react-hooks/exhaustive-deps -- 두 목록만 읽는다.
  const knownRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const live = new Set(objectiveRecords.map((record) => record.id));
    for (const id of knownRef.current) if (!live.has(id)) { shown.delete(id); sizes.delete(id); zooms.delete(id); }
    knownRef.current = live;
  }, [objectiveRecords, shown, sizes, zooms]);
  const descriptor = findAgentObjectiveKind(objectiveRecordKinds);
  if (!descriptor?.render) return null;
  return objectiveRecords.map((objectiveRecord) => {
    const parked = !slots.has(objectiveRecord.id);
    // 슬롯에 선 본문만 둔다. releaseParkedBodies가 false면 한 번 선 본문도 남긴다.
    if (parked && (releaseParkedBodies || !shown.has(objectiveRecord.id))) return null;
    const config = configs.get(objectiveRecord.id) ?? defaultConfig(objectiveRecord, state);
    const lastVisibleZoom = zooms.get(objectiveRecord.id);
    const lastVisibleSize = sizes.get(objectiveRecord.id);
    return (
      <PooledObjectiveBody
        key={objectiveRecord.id}
        objectiveRecord={objectiveRecord}
        descriptor={descriptor}
        config={parked && lastVisibleZoom !== undefined ? { ...config, zoom: lastVisibleZoom } : config}
        capabilities={capabilities}
        slot={slots.get(objectiveRecord.id) ?? parking}
        parked={parked}
        parkingWidth={lastVisibleSize?.width ?? config.geometry.width}
        parkingHeight={lastVisibleSize?.height ?? config.geometry.height}
      />
    );
  });
}

function sameBodyConfig(previous: ObjectiveBodyConfig | undefined, next: ObjectiveBodyConfig): boolean {
  if (!previous) return false;
  return previous.active === next.active
    && previous.keyboardFocusRequestId === next.keyboardFocusRequestId
    && previous.objectiveRecord === next.objectiveRecord
    && previous.geometry.x === next.geometry.x
    && previous.geometry.y === next.geometry.y
    && previous.geometry.width === next.geometry.width
    && previous.geometry.height === next.geometry.height
    && previous.geometry.zIndex === next.geometry.zIndex
    && previous.theme === next.theme
    && previous.language === next.language
    && previous.zoom === next.zoom
    && previous.onActivate === next.onActivate
    && previous.onClose === next.onClose
    && previous.onGeometryChange === next.onGeometryChange
    && previous.onRequestCompanions === next.onRequestCompanions
    && previous.companionsOpen === next.companionsOpen
    && previous.hiddenCompanionPanelIds === next.hiddenCompanionPanelIds
    && previous.onSetCompanionPanelVisible === next.onSetCompanionPanelVisible
    && previous.bodyLive === next.bodyLive
    && previous.mobileObjective === next.mobileObjective;
}

const PooledObjectiveBody = memo(function PooledObjectiveBody({ objectiveRecord, descriptor, config, capabilities, slot, parked, parkingWidth, parkingHeight }: {
  readonly objectiveRecord: ObjectiveRecord;
  readonly descriptor: ObjectiveKindDescriptor;
  readonly config: ObjectiveBodyConfig;
  readonly capabilities: ReturnType<typeof createHostCapabilities>;
  readonly slot: HTMLDivElement | null;
  readonly parked: boolean;
  readonly parkingWidth: number;
  readonly parkingHeight: number;
}) {
  const mountNode = useMemo(() => {
    const element = document.createElement("div");
    element.className = "objective-body-mount";
    element.dataset.objectiveRecordBodyMount = objectiveRecord.id;
    return element;
  }, [objectiveRecord.id]);
  const configRef = useRef(config);
  configRef.current = config;

  useLayoutEffect(() => {
    if (!slot || mountNode.parentElement === slot) return;
    if (parked) {
      mountNode.style.width = `${parkingWidth}px`;
      mountNode.style.height = `${parkingHeight}px`;
    } else {
      mountNode.style.removeProperty("width");
      mountNode.style.removeProperty("height");
    }
    slot.appendChild(mountNode);
  }, [mountNode, parked, parkingHeight, parkingWidth, slot]);

  // mountNode는 명령형으로 만든 DOM이라 portal 내용이 unmount돼도 React가 회수하지 않는다.
  // 정리는 이 전용 effect가 맡는다 — 위 슬롯 이동 effect의 cleanup에 넣으면 slot이 바뀔 때마다
  // 노드가 DOM에서 분리됐다 다시 붙어 스크롤·포커스 상태가 끊긴다. deps가 mountNode뿐이라 실제로는 언마운트 시점에만 돈다.
  useLayoutEffect(() => () => { mountNode.remove(); }, [mountNode]);

  const current = config;
  const t = useT();
  const context = {
    objectiveId: objectiveRecord.id,
    theaterId: objectiveRecord.theaterId,
    pluginId: null,
    type: "agent",
    objectiveRecord,
    geometry: current.geometry,
    active: current.active,
    ...(current.keyboardFocusRequestId === undefined ? {} : { keyboardFocusRequestId: current.keyboardFocusRequestId }),
    ...(current.mobileObjective === undefined ? {} : { mobileObjective: current.mobileObjective }),
    zoom: current.zoom,
    theme: current.theme,
    language: current.language,
    api: capabilities.api,
    lifecycle: capabilities.lifecycle,
    notifications: capabilities.notifications,
    objectiveRecords: capabilities.objectiveRecords,
    preferences: capabilities.preferences,
    runtime: capabilities.runtime,
    runtimeState: current.runtimeState,
    // 주차는 슬롯이 없다는 뜻이다. config가 live라고 말해도 화면 밖에 있으면 스트림을 열지 않는다.
    bodyLive: parked ? false : current.bodyLive !== false,
    statusDetail: capabilities.statusDetail,
    composer: capabilities.composer,
    navigate: capabilities.navigate,
    rail: capabilities.rail,
    onActivate: () => configRef.current?.onActivate(),
    onClose: () => configRef.current?.onClose(),
    onGeometryChange: (geometry: ObjectiveGeometry) => configRef.current?.onGeometryChange(geometry),
    // Forwarded only when the host declares them; wrapping an absent callback would turn "no
    // companions here" into a handler that exists and does nothing.
    onRequestCompanions: current.onRequestCompanions === undefined
      ? undefined
      : (open: boolean) => configRef.current?.onRequestCompanions?.(open),
    companionsOpen: current.companionsOpen,
    hiddenCompanionPanelIds: current.hiddenCompanionPanelIds,
    onSetCompanionPanelVisible: current.onSetCompanionPanelVisible === undefined
      ? undefined
      : (id: string, visible: boolean) => configRef.current?.onSetCompanionPanelVisible?.(id, visible),
  } satisfies ObjectiveRenderContext;

  return createPortal(
    <FeatureErrorBoundary fallback={<div className="fc-plugin-error">{t("pane.objectiveRecordFailed")}</div>}>
      <PluginBody render={descriptor.render!} context={context} />
    </FeatureErrorBoundary>,
    mountNode,
  );
}, (prev, next) => prev.objectiveRecord === next.objectiveRecord
  && prev.descriptor === next.descriptor
  && prev.capabilities === next.capabilities
  && prev.slot === next.slot
  && prev.parked === next.parked
  && prev.parkingWidth === next.parkingWidth
  && prev.parkingHeight === next.parkingHeight
  && prev.config.runtimeState === next.config.runtimeState
  && sameBodyConfig(prev.config, next.config));

// render를 JSX children 자리에서 바로 호출하면 그 평가가 PooledObjectiveBody의 렌더 중에 일어난다.
// 그 시점에는 FeatureErrorBoundary가 아직 트리에 없어 플러그인의 동기 throw를 잡지 못하고 셸까지 올라간다.
// 호출을 바운더리 자식 컴포넌트 안으로 내려 캔버스 경로(PluginObjectiveRenderer)와 같은 보호를 유지한다.
function PluginBody({ render, context }: {
  readonly render: NonNullable<ObjectiveKindDescriptor["render"]>;
  readonly context: ObjectiveRenderContext;
}) {
  return <>{render(context) as ReactNode}</>;
}
