import { useEffect, useState, type ReactNode, type RefObject } from "react";
import type { ConsoleRosterCommander, ConsoleRosterCommodore, ConsoleRosterRun } from "@fleet-console/protocol/desktop/console-section";

import { commodoreListLoaded, selectMobileCommodore, useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { MongleAvatar } from "../../../../../features/workspace/client/components/mongle-avatar.js";
import { commodoreAvatarKey, fallbackMongleBase, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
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
import { useServerAttention, type ServerAttentionSnapshot } from "../../runtime/server-attention.js";
import {
  consumePendingServerJump,
  requestServerJump,
  serverStatusMessageKey,
  serverUrgentCount,
  usePendingServerJump,
} from "../../runtime/server-navigation.js";
import { resolveServerMark, type ServerStore } from "../../runtime/server-store.js";
import { getScreenStorage } from "../../runtime/screen-runtime.js";
import { focusObjective } from "../../integration/store.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { setMobileDestination, setMobileListTheater, setMobileReturnDestination } from "./mobile-store.js";

/*
 * 다중 서버 심리스 모바일 홈(계약 6.1·6.2, `design.md` 4.3절) —
 * 서버가 1대뿐이면 `local`을 그대로 돌려주어 canary 단일 서버 화면과 동일하다(머리글·요청 0건).
 * 2대 이상이면 `connections.all` 순서대로 서버별 머리글 섹션을 세우고, 활성 서버 안에 `local`을,
 * 비활성 서버에는 `core:attention` 경량 명부와 1탭 이동을 그린다.
 */

const FOLDED_KEY = "fleet-console.mobile-console-folded";
const CHIP_LIMIT = 3;

/** 홈 사령관 열기 — 홈 행·서버 간 도착 이동이 같은 길을 쓴다. */
export function openMobileHomeCommodore(commodore: ConsoleCommodoreSummary): void {
  setMobileReturnDestination(null);
  selectMobileCommodore(commodore.commodoreId);
  // 바로가기의 범위는 마지막으로 연 사령관의 Theater 목록 첫 줄이다 — 옛 사령관 고르기 시트와 같은 규칙.
  const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
  if (home) setMobileListTheater({ commodoreId: commodore.commodoreId, theaterId: home });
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
    const objective = jump.commanderId
      ? state.objectiveRecords.find((record) => record.id === jump.commanderId && record.commodoreId === commodore.commodoreId)
      : undefined;
    if (objective) {
      setMobileReturnDestination(null);
      selectMobileCommodore(commodore.commodoreId);
      setMobileDestination({ kind: "home" });
      focusObjective(objective.id);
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

function readFolded(getItem: (key: string) => string | null): ReadonlySet<string> {
  try {
    const raw = getItem(FOLDED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 64) : []);
  } catch {
    return new Set();
  }
}

function writeFolded(storage: { readonly device: { set(k: string, v: string): void }; flush(): void }, folded: ReadonlySet<string>): void {
  storage.device.set(FOLDED_KEY, JSON.stringify([...folded]));
  storage.flush();
}

/** 머리글 접기 — 이 기기 로컬 저장. */
function useFoldedConsoles(): readonly [ReadonlySet<string>, (id: string) => void] {
  const runtime = useOptionalScreenRuntime();
  const [folded, setFolded] = useState<ReadonlySet<string>>(() =>
    readFolded((key) => (runtime?.storage ?? getScreenStorage()).device.get(key)),
  );
  const toggle = (id: string) => setFolded((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    writeFolded(runtime?.storage ?? getScreenStorage(), next);
    return next;
  });
  return [folded, toggle];
}

/**
 * 홈 사령관 목록 자리. 서버가 1대뿐이면 `local`을 그대로 돌려준다(canary 동일 화면).
 * 2대 이상이면 `connections.all` 순서대로 서버 머리글 섹션을 세우고, 활성 서버 섹션 안에 `local`을 넣는다.
 */
export function MobileConsoleHomeList({ local }: { readonly local: ReactNode; readonly scrollRef?: RefObject<HTMLElement | null> }) {
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const [folded, toggle] = useFoldedConsoles();

  if (serverStores.length <= 1 || activeServerStore === null) return <>{local}</>;

  return (
    <>
      {serverStores.map((store) => store.id === activeServerStore.id
        ? (
          <MobileActiveServerSection
            key={store.id}
            store={store}
            folded={folded.has(store.id)}
            onToggle={() => toggle(store.id)}
          >
            {local}
          </MobileActiveServerSection>
        )
        : (
          <MobileInactiveServerSection
            key={store.id}
            store={store}
            folded={folded.has(store.id)}
            onToggle={() => toggle(store.id)}
          />
        ))}
    </>
  );
}

/** 다중 서버일 때 다른 서버 섹션이 있는가 — 활성 서버에 사령관이 없어도 홈을 세운다. */
export function useMobileConsolesSeamless(): boolean {
  return useOptionalServerStores().length > 1;
}

function MobileServerSectionHead({
  store,
  active,
  folded,
  onToggle,
  count,
  attention,
}: {
  readonly store: ServerStore;
  readonly active: boolean;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly count?: number;
  readonly attention?: ServerAttentionSnapshot | null;
}) {
  const t = useT();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  useSlotValue(store.connection.mark);
  const mark = resolveServerMark(store.connection);

  const urgent = !active && status === "open" && attention ? serverUrgentCount(attention) : 0;
  const unread = !active && status === "open" && attention ? attention.unread : 0;
  const working = !active && status === "open" && attention ? attention.working : 0;
  const statusBadge = active
    ? t("screen.servers.current")
    : status !== "open"
      ? t(serverStatusMessageKey(status))
      : null;

  return (
    <h2 className="mobile-console-head">
      <button type="button" data-press="r1" className="mobile-console-toggle" aria-expanded={!folded} onClick={onToggle}>
        <MobileMonogram label={label} toneKey={label} tone={mark.tone} letters={mark.letters} round size={22} />
        <span className="mobile-console-name">{label}</span>
        {access === "monitoring" ? <span className="mobile-console-tag">{t("screen.servers.readOnly")}</span> : null}
        {statusBadge ? (
          <span className="mobile-console-status" data-status={active ? "active" : status}>
            {statusBadge}
          </span>
        ) : null}
        {urgent > 0 ? (
          <span className="screen-attention-pill is-urgent" aria-label={t("screen.servers.attentionUrgent", { count: String(urgent) })}>
            {urgent}
          </span>
        ) : unread > 0 ? (
          <span className="screen-attention-pill" aria-label={t("screen.servers.attentionUnread", { count: String(unread) })}>
            {unread}
          </span>
        ) : working > 0 ? (
          <span className="side-server-working-dot" aria-hidden="true" />
        ) : null}
        {folded && count !== undefined && count > 0 && urgent === 0 && unread === 0 ? (
          <span className="mobile-console-count">{count}</span>
        ) : null}
        <span className="mobile-conv-gap" />
        <MobileIcon name={folded ? "right" : "down"} size={14} />
      </button>
    </h2>
  );
}

function MobileActiveServerSection({
  store,
  folded,
  onToggle,
  children,
}: {
  readonly store: ServerStore;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const label = useSlotValue(store.connection.label);
  return (
    <section className="mobile-console-group is-active" data-console-id={store.id} data-server-section={store.id} aria-label={label}>
      <MobileServerSectionHead store={store} active folded={folded} onToggle={onToggle} />
      {folded ? null : children}
    </section>
  );
}

function rosterMongleState(run: ConsoleRosterRun): MongleState {
  return run === "working" ? "running" : run === "waiting" ? "awaiting" : "idle";
}

function chipTone(run: ConsoleRosterRun): "awaiting" | "running" | "idle" {
  return run === "working" ? "running" : run === "waiting" ? "awaiting" : "idle";
}

function MobileInactiveServerSection({
  store,
  folded,
  onToggle,
}: {
  readonly store: ServerStore;
  readonly folded: boolean;
  readonly onToggle: () => void;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const attention = useServerAttention(store);
  const roster = attention.roster;
  const rows = status === "unauthorized" || status === "incompatible" ? [] : roster?.commodores ?? [];
  const isStopped = status === "closed" || status === "unauthorized" || status === "incompatible";
  const dim = status === "closed" && rows.length > 0;

  const open = (commodore: ConsoleRosterCommodore, commander: ConsoleRosterCommander | null) => {
    if (!runtime) return;
    requestServerJump(runtime.servers, store, { commodoreId: commodore.id, commanderId: commander?.id ?? null });
  };

  const render = (commodore: ConsoleRosterCommodore) => (
    <MobileRosterRow key={commodore.id} consoleId={store.id} commodore={commodore} onOpen={open} />
  );

  const note = isStopped
    ? null
    : attention.rosterStatus === "unsupported"
      ? t("screen.servers.rosterUnsupported")
      : attention.rosterStatus === "unavailable" && rows.length === 0
        ? t("screen.servers.rosterUnavailable")
        : attention.rosterStatus === "ok" && rows.length === 0
          ? t("screen.servers.emptyRoster")
          : null;

  const known = new Set((roster?.sections ?? []).map((section) => section.id));
  const grouped = rows.length > 0 && known.size > 0;

  return (
    <section
      className={`mobile-console-group${dim ? " is-dim" : ""}`}
      data-console-id={store.id}
      data-server-section={store.id}
      data-status={status}
      aria-label={label}
    >
      <MobileServerSectionHead
        store={store}
        active={false}
        folded={folded}
        onToggle={onToggle}
        count={rows.length + (roster?.more ?? 0)}
        attention={attention}
      />
      {folded ? null : (
        <>
          {note ? <p className="mobile-console-note">{note}</p> : null}
          {isStopped || rows.length === 0 ? (
            <div className="mobile-console-actions">
              {status === "closed" ? (
                <button type="button" data-press="r1" className="mobile-console-action" onClick={() => store.reopenByUser()}>
                  {t("screen.servers.reconnect")}
                </button>
              ) : null}
              {status === "unauthorized" ? (
                <button type="button" data-press="r1" className="mobile-console-action" onClick={() => runtime?.servers.select(store.id)}>
                  {t("screen.status.repairSubmit")}
                </button>
              ) : null}
              {status === "incompatible" ? (
                <button type="button" data-press="r1" className="mobile-console-action" onClick={() => store.reopenByUser()}>
                  {t("screen.status.checkAgain")}
                </button>
              ) : null}
              {status !== "unauthorized" ? (
                <button
                  type="button"
                  data-press="r1"
                  className="mobile-console-action"
                  data-server-switch={store.id}
                  onClick={() => runtime?.servers.select(store.id)}
                >
                  {t("screen.servers.switchHere")}
                </button>
              ) : null}
            </div>
          ) : null}
          {grouped && roster?.sections
            ? <MobileRosterSections sections={roster.sections} unsectionedCollapsed={roster.unsectionedCollapsed === true} rows={rows} render={render} />
            : rows.map(render)}
          {roster && roster.more > 0 && rows.length > 0 ? <p className="mobile-console-note">{t("mobile.consoles.more", { count: String(roster.more) })}</p> : null}
        </>
      )}
    </section>
  );
}

/** 다른 서버 명부의 사용자 섹션 — 그 서버의 접힘에서 시작하고, 누르면 이 화면에서만 펼치고 접는다. */
function MobileRosterSections({ sections, unsectionedCollapsed, rows, render }: {
  readonly sections: readonly { readonly id: string; readonly name: string; readonly collapsed?: true }[];
  readonly unsectionedCollapsed: boolean;
  readonly rows: readonly ConsoleRosterCommodore[];
  readonly render: (commodore: ConsoleRosterCommodore) => ReactNode;
}) {
  const t = useT();
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const known = new Set(sections.map((section) => section.id));
  const unsectioned = rows.filter((row) => row.section === undefined || !known.has(row.section));
  const group = (id: string | null, name: string, stored: boolean, members: readonly ConsoleRosterCommodore[]) => {
    const key = id ?? "";
    const collapsed = stored !== flipped.has(key);
    const toggle = () => setFlipped((current) => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; });
    return <section key={id ?? "none"} className="mobile-home-section" aria-label={name}>
      <h3 className="mobile-home-section-heading">
        <button type="button" data-press="r1" className="mobile-home-section-toggle" aria-expanded={!collapsed} onClick={toggle}>
          <span className="mobile-home-section-name">{name}</span><MobileIcon name={collapsed ? "right" : "down"} size={14} />
        </button>
      </h3>
      {collapsed ? null : members.length ? members.map(render) : <p className="mobile-home-section-empty">{t("mobile.home.sectionEmpty")}</p>}
    </section>;
  };
  return <>
    {unsectioned.length > 0 ? group(null, t("sidebar.commodoreSection.none"), unsectionedCollapsed, unsectioned) : null}
    {sections.map((section) => group(section.id, section.name, section.collapsed === true, rows.filter((row) => row.section === section.id)))}
  </>;
}

/** 다른 서버의 사령관 한 줄 — 홈 사령관 행과 같은 모양(아바타 외형·run·미리보기·진행 목표 칩). */
function MobileRosterRow({ consoleId, commodore, onOpen }: {
  readonly consoleId: string;
  readonly commodore: ConsoleRosterCommodore;
  readonly onOpen: (commodore: ConsoleRosterCommodore, commander: ConsoleRosterCommander | null) => void;
}) {
  const t = useT();
  const look = commodore.look ?? { base: fallbackMongleBase(commodoreAvatarKey(commodore.id)), tone: null };
  const tone = look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
  const commanders = commodore.commanders ?? [];
  const extra = Math.max(0, commanders.length - CHIP_LIMIT) + (commodore.moreCommanders ?? 0);
  return (
    <div className="mobile-home-commodore-item">
      <button
        type="button"
        data-press="r1"
        className="mobile-conv-row is-commodore"
        data-roster-console={consoleId}
        data-roster-commodore={commodore.id}
        onClick={() => onOpen(commodore, null)}
      >
        <span className="mobile-conv-row-av"><MongleAvatar base={look.base} tone={tone} role="commodore" state={rosterMongleState(commodore.run)} size={52} label="" decorative /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{commodore.name}</span></span>
          <span className="mobile-conv-row-sub">{commodore.preview?.trim() || t("mobile.home.noMessage")}</span>
        </span>
      </button>
      {commanders.length > 0 ? (
        <div className="mobile-home-obj-chips">
          {commanders.slice(0, CHIP_LIMIT).map((commander) => {
            const chip = chipTone(commander.run);
            return (
              <button
                key={commander.id}
                type="button"
                data-press="r1"
                className="mobile-home-obj-chip"
                data-tone={chip}
                data-roster-commander={commander.id}
                onClick={() => onOpen(commodore, commander)}
              >
                <span className={`mobile-home-obj-dot is-${chip}`} aria-hidden="true" />
                <span className="mobile-home-obj-title">{commander.title}</span>
                {commander.total > 0 ? <span className="mobile-home-obj-prog">{`${commander.done}/${commander.total}`}</span> : null}
              </button>
            );
          })}
          {extra > 0 ? <span className="mobile-home-obj-chip is-more">{t("mobile.consoles.moreCommanders", { count: String(extra) })}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
