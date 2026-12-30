import { useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { ConsoleRosterCommodore, ConsoleRosterRun } from "@fleet-console/protocol/desktop/console-section";

import { openCommanderOnPhone } from "../../../../../features/commodore/client/board.js";
import { commodoreListLoaded, selectMobileCommodore, useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { useCommodoreOutfit } from "../../../../../features/the-world/client/world-store.js";
import { MongleAvatar } from "../../../../../features/character/portrait/mongle-avatar.js";
import { commodoreAvatarKey, fallbackMongleBase, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenRuntime,
  useOptionalScreenSlots,
  useOptionalServerStores,
  useSlotValue,
} from "../../runtime/screen-context.js";
import { announceDesktopReady } from "../../integration/desktop-ready.js";
import { MachineIcon } from "../../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import { ServerAdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { openConsoleSwitcher } from "../../integration/mobile-appearance-store.js";
import { useFleetName, useFleets, useOtherFleetsWaiting } from "../../runtime/fleets.js";
import { useManagedServer } from "../../runtime/managed-server.js";
import { getServerAttentionSnapshot, subscribeServerAttention, useServerAttention } from "../../runtime/server-attention.js";
import {
  consumePendingServerJump,
  requestServerJump,
  usePendingServerJump,
} from "../../runtime/server-navigation.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MobileIcon } from "./mobile-icons.js";
import { pushMobileSheet, setMobileDestination, setMobileListTheater, setMobileReturnDestination } from "./mobile-store.js";

/*
 * 모바일 홈의 함대와 머신.
 * 목록에는 지금 함대만 선다. 같은 함대의 다른 머신에 있는 사령관은 머리글 없이 이어 붙고, 다른 함대는 머리의 이름 단추로 건너간다.
 */

/** 홈 사령관 열기 — 홈 행·서버 간 도착 이동이 같은 길을 쓴다. */
export function openMobileHomeCommodore(commodore: ConsoleCommodoreSummary): void {
  setMobileReturnDestination(null);
  selectMobileCommodore(commodore.commodoreId);
  // 바로가기의 범위는 마지막으로 연 사령관의 Theater 목록 첫 줄이다 — 옛 사령관 고르기 시트와 같은 규칙.
  const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
  setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null);
  setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: commodore.commodoreId } });
}

/**
 * 다른 서버 섹션에서 사령관·지휘관을 눌러 전환한 도착 이동을 소비한다.
 * 활성 서버의 사령관 목록(및 지휘관 지정 시 목표 기록)이 수화된 뒤 1회 적용한다.
 */
export function useMobileConsoleArrival(): void {
  const commodores = useCommodoreList();
  const state = useConsoleState();
  const activeServerStore = useOptionalActiveServerStore();
  const pendingJump = usePendingServerJump(activeServerStore?.id ?? null);
  const ready = state.bootstrapped && commodoreListLoaded();
  useEffect(() => {
    if (!ready || !pendingJump) return;
    if (pendingJump.commanderId && !state.objectiveRecordsHydrated) return;
    const jump = consumePendingServerJump(activeServerStore?.id ?? null);
    if (!jump) return;
    const commodore = commodores.find((row) => row.commodoreId === jump.commodoreId);
    if (!commodore) return;
    const record = state.objectiveRecords.find((item) => item.id === jump.commanderId);
    // 시작하지 않은 목표에는 기록이 없다. 그때 어디로 갈지는 여는 쪽이 정한다.
    if (jump.commanderId && (!record || record.commodoreId === commodore.commodoreId)) {
      setMobileReturnDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: commodore.commodoreId } });
      selectMobileCommodore(commodore.commodoreId);
      const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
      setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null);
      openCommanderOnPhone(commodore.commodoreId, jump.commanderId);
      return;
    }
    openMobileHomeCommodore(commodore);
  }, [ready, commodores, state.objectiveRecords, state.objectiveRecordsHydrated, pendingJump, activeServerStore]);
}

/** 호환용 no-op 훅(구 네이티브 브리지 제거 뒤 `core:scroll-memory`가 스크롤을 맡는다). */
export function useMobileHomeScrollRestore(_scrollRef: RefObject<HTMLElement | null>): void {
  // no-op
}

/** 실제 compact 콘텐츠가 커밋되었을 때 `slots.shell.signalReady`를 1회 알린다. */
export function useMobileFirstPaintSignal(screen: { readonly ready: boolean; readonly kind: "objective" | "commodore" | "home" | "other" }): void {
  const slots = useOptionalScreenSlots();
  useEffect(() => {
    if (!screen.ready || !slots?.shell.signalReady) return undefined;
    return announceDesktopReady({
      signalReady: slots.shell.signalReady,
      immediate: true,
      allowHiddenFallback: true,
    });
  }, [screen.ready, slots?.shell.signalReady]);
}

/** 호환용 no-op 훅(비활성 서버 명부는 각 섹션의 `useServerAttention`이 직접 갱신한다). */
export function useMobileRosterPoll(): void {
  // no-op
}

/** 홈 사령관 목록 자리. `local` 뒤에 같은 함대의 다른 머신에 있는 사령관을 잇는다. */
export function MobileConsoleHomeList({ local, names }: { readonly local: ReactNode; readonly names: readonly string[]; readonly scrollRef?: RefObject<HTMLElement | null> }) {
  const active = useOptionalActiveServerStore();
  const { current } = useFleets();
  const others = useMemo(() => current?.machines.filter((store) => store !== active) ?? [], [current, active]);
  const rosterNames = useRosterNames(others);
  return <>
    {local}
    {others.map((store, index) => <MobileMachineRows key={store.id} store={store}
      names={[...names, ...rosterNames.filter((_, other) => other !== index).flat()]} />)}
  </>;
}

/** 머신마다 그 명부에 있는 사령관 이름. `stores`와 같은 순서다. */
function useRosterNames(stores: readonly ServerStore[]): readonly (readonly string[])[] {
  const subscribe = useCallback((listener: () => void) => {
    const offs = stores.map((store) => subscribeServerAttention(store, listener));
    return () => { for (const off of offs) off(); };
  }, [stores]);
  // 스냅숏이 호출마다 새 배열이면 끝없이 다시 그리므로 문자열로 견준다.
  const key = useSyncExternalStore(subscribe, () => JSON.stringify(stores.map((store) => getServerAttentionSnapshot(store).roster?.commodores.map((commodore) => commodore.name) ?? [])));
  return useMemo(() => JSON.parse(key) as string[][], [key]);
}

/** 지금 함대의 다른 머신에 있는 사령관 수. */
export function useOtherMachineCommodoreCount(): number {
  const { current } = useFleets();
  const active = useOptionalActiveServerStore();
  const others = useMemo(() => current?.machines.filter((store) => store !== active) ?? [], [current, active]);
  const subscribe = useCallback((listener: () => void) => {
    const offs = others.map((store) => subscribeServerAttention(store, listener));
    return () => { for (const off of offs) off(); };
  }, [others]);
  return useSyncExternalStore(subscribe, () => others.reduce((sum, store) => sum + (getServerAttentionSnapshot(store).roster?.commodores.length ?? 0), 0));
}

/** 지금 함대의 이름 단추. 함대가 하나면 서지 않는다. */
export function MobileFleetPill({ className, size }: { readonly className: string; readonly size: number }) {
  const t = useT();
  const { fleets, current } = useFleets();
  const name = useFleetName(current?.lead ?? null);
  const waiting = useOtherFleetsWaiting();
  if (!current || fleets.length < 2) return null;
  return <button type="button" data-press="r1" className={className} data-mobile-console-switcher="" aria-haspopup="menu"
    aria-label={waiting ? `${t("fleet.switchAria", { name })} · ${t("fleet.waiting")}` : t("fleet.switchAria", { name })}
    onClick={() => { if (!openConsoleSwitcher()) pushMobileSheet({ kind: "console" }); }}>
    <ServerAdmiralAvatar server={current.lead} state="idle" size={size} decorative />
    <span className="mobile-fleet-name">{name}</span>
    {waiting ? <span className="fleet-waiting-dot" aria-hidden="true" /> : <MobileIcon name="down" size={14} />}
  </button>;
}

/** 다른 연결이 있는가 — 활성 서버에 사령관이 없어도 홈을 세워 함대를 바꿀 자리를 둔다. */
export function useMobileConsolesSeamless(): boolean {
  return useOptionalServerStores().length > 1;
}

function rosterMongleState(run: ConsoleRosterRun): MongleState {
  return run === "working" ? "running" : run === "waiting" ? "awaiting" : "idle";
}

/** `names`는 이 머신을 뺀 함대 안 사령관 이름이다. 겹치면 머신 이름을 붙인다. */
function MobileMachineRows({ store, names }: { readonly store: ServerStore; readonly names: readonly string[] }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const managed = useManagedServer(store);
  const rows = useServerAttention(store).roster?.commodores ?? [];
  if (status === "unauthorized") return null;
  // 버전이 맞지 않으면 사령관 목록을 받을 수 없다. 빠진 것으로 보이지 않게 머신 이름으로 한 줄을 세우고, 누르면 안내로 간다.
  if (status === "incompatible") return <div className="mobile-machine-rows is-off" data-server-section={store.id}>
    <article className="mobile-home-commodore"><button type="button" data-press="r1" className="mobile-conv-row is-commodore" onClick={() => runtime?.servers.select(store.id)}>
      <span className="mobile-conv-row-av"><span className="mobile-conv-round is-static"><MachineIcon /></span></span>
      <span className="mobile-conv-row-copy">
        <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{label}</span></span>
        <span className="mobile-conv-row-sub">{t(managed.statusLabel)}</span>
      </span>
    </button></article>
  </div>;
  const off = managed.displayState === "stopped" ? t("fleet.machineOff") : managed.label || status !== "open" ? t(managed.statusLabel) : null;
  return <div className={`mobile-machine-rows${off ? " is-off" : ""}`} data-server-section={store.id}>
    {rows.map((commodore) => <MobileRosterRow key={commodore.id} consoleId={store.id} commodore={off ? { ...commodore, run: "quiet" } : commodore}
      machine={off ? `${label} · ${off}` : names.includes(commodore.name) ? label : null}
      onOpen={() => { if (runtime) requestServerJump(runtime.servers, store, { commodoreId: commodore.id }); }} />)}
  </div>;
}

/** 다른 서버의 사령관 한 줄 — 홈 사령관 행과 같은 모양(아바타 외형·run·미리보기). */
function MobileRosterRow({ consoleId, commodore, machine, onOpen }: {
  readonly consoleId: string;
  readonly commodore: ConsoleRosterCommodore;
  readonly machine: string | null;
  readonly onOpen: () => void;
}) {
  const t = useT();
  const outfit = useCommodoreOutfit(commodore.id);
  const look = commodore.look ?? { base: fallbackMongleBase(commodoreAvatarKey(commodore.id)), tone: null };
  const tone = look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  return (
    <article className="mobile-home-commodore"><button
      type="button"
      data-press="r1"
      className="mobile-conv-row is-commodore"
      data-roster-console={consoleId}
      data-roster-commodore={commodore.id}
      onClick={onOpen}
    >
      <span className="mobile-conv-row-av"><MongleAvatar base={look.base} tone={tone} role="commodore" state={rosterMongleState(commodore.run)} outfit={outfit} size={48} label="" decorative /></span>
      <span className="mobile-conv-row-copy">
        <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{commodore.name}</span>{machine ? <span className="mobile-machine-name">{machine}</span> : null}</span>
        <span className="mobile-conv-row-sub">{commodore.preview?.trim() || t("mobile.home.noMessage")}</span>
      </span>
    </button></article>
  );
}
