import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { popupSurfaces } from "@fleet-console/ui/popup-layer";
import type { CompanionSidePanelOwner, ScreenWindowHost } from "../../../../slots/index.js";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { AdmiralNavigationContext, type AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { CommodoreObjectivePanel } from "../../../../features/commodore/client/commodore-objective-panel.js";
import { clampUnit, evaluateCriticallyDampedSpring } from "../../../../features/commodore/client/commodore-objective-panel-spring.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../../../features/commodore/client/commodore-panel-host.js";
import { useAvatarAccent } from "../../../../features/commodore/client/avatars/avatar-accent.js";
import { openTaskforce } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { PanelFadeSwitch } from "../../../../features/commodore/client/panel-fade.js";
import { SwarmGlyph } from "../../../../features/objectives/client/swarm-glyph.js";
import { AvatarContextPill } from "../../../../features/workbench/client/conversation/context-rail/avatar-context-pill.js";
import { ContextRailHost } from "../../../../features/workbench/client/conversation/context-rail/rail.js";
import { ObjectiveContent } from "../../../../features/workbench/client/conversation/conversation-shell.js";
import { ConversationDockHost } from "../../../../features/workbench/client/conversation/conversation-dock-height.js";
import { InPlaceNavigationContext, type InPlaceNavigation } from "../../../../features/workbench/client/conversation/in-place-navigation.js";
import { useConsoleLocale } from "../i18n/index.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useFeatureRegistry } from "../integration/feature-registry-context.js";
import { findFleetObjective } from "../integration/fleet-read.js";
import { objectiveRecordsIncludingNested } from "../integration/store.js";
import { findServer, isFleetMachine, subscribeFleet, useFleetLead, useFleetMachines } from "../runtime/fleet.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../runtime/screen-storage.js";
import { ConversationPresenceSurface, useScreenSlots } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { readReducedMotion } from "./companion-chat-seat.js";
import { CommanderFace, FreshCommanderBody, useCommanderSession, useCompanionCommander } from "./companion-commander.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./desktop-side-panel.css";

/** 지휘관 대화 칸의 폭. */
const CHAT_WIDTH = 388;
/** 숨어 있던 창이 화면에 오르기를 기다리는 한도. 먼저 움직이면 나오는 앞부분이 보이지 않는다. */
const SHOW_LIMIT_MS = 400;
const FRAME_LIMIT_SEC = 0.034;
/** 입력창에서 펼친 목록과 메뉴, 떠 있는 상세. 열려 있으면 Esc는 그것들의 몫이다. */
const OPEN_LISTS = ".fc-unified-deck, .fc-composer-menu, .context-rail-fly, .avatar-context-surface:not([inert]), [data-modal-open=\"true\"]";

const ownerKey = (owner: CompanionSidePanelOwner): string => owner.commodoreId ?? "admiral";

/** 바탕화면 오른쪽 끝의 패널. 콘솔의 우측 패널과 지휘관 대화를 그대로 세우고, 여기서는 바탕과 자리, 나오고 물러나는 움직임, 닫는 규칙만 맡는다. */
export function DesktopSidePanel() {
  const chat = useContext(WindowChatContext);
  if (!chat?.sideRoot || !chat.host.onSidePanel) return null;
  return <SidePanelSlot owner={chat.sidePanel} root={chat.sideRoot} popupRoot={chat.sidePopupRoot} host={chat.host} suspended={chat.deck} onShape={chat.host.onSidePanel} />;
}

interface SlotProps {
  readonly owner: CompanionSidePanelOwner | null;
  readonly root: HTMLElement;
  readonly popupRoot: HTMLElement | null;
  readonly host: ScreenWindowHost;
  /** 갑판이 화면을 쓰거나 화면이 다른 함대를 보는 동안 물러나 있는다. 닫힌 것은 아니다. */
  readonly suspended: boolean;
  readonly onShape: NonNullable<ScreenWindowHost["onSidePanel"]>;
}

function SidePanelSlot(props: SlotProps) {
  const { owner } = props;
  const readElsewhere = (): boolean => {
    const server = owner?.connectionId ? findServer(owner.connectionId) : null;
    return server !== null && !isFleetMachine(server);
  };
  const elsewhere = useSyncExternalStore(subscribeFleet, readElsewhere, readElsewhere);
  // 닫혀도 다 물러날 때까지 보던 것을 그대로 둔다.
  const [shown, setShown] = useState<CompanionSidePanelOwner | null>(null);
  if (owner && owner !== shown) setShown(owner);
  const onGone = useCallback(() => setShown(null), []);
  return shown ? createPortal(<SidePanel {...props} shown={shown} open={owner !== null && !props.suspended && !elsewhere} onGone={onGone} />, props.root) : null;
}

interface Slide {
  readonly value: number;
  readonly speed: number;
  readonly target: number;
}

const STILL: Slide = { value: 0, speed: 0, target: 0 };

function SidePanel({ owner, shown, open, root, popupRoot, host, onShape, onGone }: SlotProps & {
  readonly shown: CompanionSidePanelOwner;
  readonly open: boolean;
  readonly onGone: () => void;
}) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const lead = useFleetLead();
  const machines = useFleetMachines();
  const admiral = useAdmiralSettled();
  const { shell } = useScreenSlots();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const chatRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState(0);
  /** 패널 왼쪽에 편 지휘관. 콘솔이 고른 대화와는 따로다. */
  const [commander, setCommander] = useState<string | null>(null);
  /** 접히는 동안 남겨 둔 지휘관. */
  const [heldCommander, setHeldCommander] = useState<string | null>(null);
  if (commander && commander !== heldCommander) setHeldCommander(commander);

  const key = ownerKey(shown);
  // 상세를 떠나거나 주인이 바뀌면 그 상세에서 편 대화도 접는다.
  const [chatOwner, setChatOwner] = useState(key);
  if (chatOwner !== key) {
    setChatOwner(key);
    setCommander(null);
  }

  // ── 자리와 움직임 ──
  const commanderRef = useRef(commander);
  const motion = useRef({ panel: STILL, chat: STILL, frame: 0, last: 0, widest: 0, told: "" });
  const latest = useRef({ panelWidth, onShape, onGone, owner, open });
  latest.current = { panelWidth, onShape, onGone, owner, open };

  const draw = useCallback(() => {
    const { panel, chat } = motion.current;
    const box = boxRef.current;
    const chatBox = chatRef.current;
    if (!box || !chatBox) return;
    const hidden = panel.value <= 0 && panel.target === 0;
    box.style.visibility = hidden ? "hidden" : "visible";
    box.style.transform = panel.value === 1 ? "" : `translate3d(${(1 - panel.value) * (latest.current.panelWidth + 24)}px, 0, 0)`;
    box.style.opacity = String(clampUnit(panel.value * 3.3));
    chatBox.style.width = `${chat.value * CHAT_WIDTH}px`;
    chatBox.style.opacity = String(clampUnit(chat.value * 2));
    chatBox.style.visibility = chat.value <= 0 && chat.target === 0 ? "hidden" : "visible";
  }, []);

  /** 누를 수 있는 자리를 알린다. Windows는 창 모양 밖의 그림을 자르므로, 움직이는 동안에는 지나온 자리와 도착할 자리를 모두 넣는다. */
  const tell = useCallback((gone = false) => {
    const now = motion.current;
    const { panelWidth: wide } = latest.current;
    // 창이 화면에 오르기를 기다리는 동안 설 자리를 먼저 알린다. 그 밑에 선 캐릭터가 패널보다 먼저 비킨다.
    const settled = (latest.current.open && wide > 0 ? 1 : now.panel.target) * (wide + (commanderRef.current ? CHAT_WIDTH : 0));
    const current = now.panel.value > 0 ? wide + now.chat.value * CHAT_WIDTH : 0;
    now.widest = now.frame ? Math.max(now.widest, settled, current) : settled;
    const zoom = host.getZoomFactor?.() ?? 1;
    const dip = (left: number, top: number, right: number, bottom: number): CompanionBounds[] => {
      const x = Math.max(0, Math.floor(left * zoom));
      const y = Math.max(0, Math.floor(top * zoom));
      const width = Math.ceil(right * zoom) - x;
      const height = Math.ceil(bottom * zoom) - y;
      return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
    };
    const area = root.getBoundingClientRect();
    const rects = gone ? [] : [
      ...now.widest > 0 ? dip(area.width - now.widest, 0, area.width, area.height) : [],
      ...popupSurfaces(popupRoot).flatMap((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return dip(left, top, Math.min(right, area.width), Math.min(bottom, area.height));
      }),
    ];
    const shape = { rects, width: Math.round(settled * zoom), ...(gone ? { gone: true as const } : {}) };
    const text = JSON.stringify(shape);
    if (text === now.told) return;
    now.told = text;
    latest.current.onShape(shape);
  }, [host, popupRoot, root]);

  const run = useCallback(() => {
    const now = motion.current;
    const settle = (): void => {
      now.frame = 0;
      draw();
      const gone = now.panel.target === 0 && latest.current.owner === null;
      tell(gone);
      if (now.chat.target === 0) setHeldCommander(null);
      if (gone) latest.current.onGone();
    };
    if (readReducedMotion(undefined)) {
      cancelAnimationFrame(now.frame);
      now.panel = { value: now.panel.target, speed: 0, target: now.panel.target };
      now.chat = { value: now.chat.target, speed: 0, target: now.chat.target };
      settle();
      return;
    }
    if (now.frame) {
      tell();
      return;
    }
    const step = (at: number): void => {
      const elapsed = Math.min(FRAME_LIMIT_SEC, (at - now.last) / 1000);
      now.last = at;
      let moving = false;
      for (const part of ["panel", "chat"] as const) {
        const { value, speed, target } = now[part];
        if (value === target && speed === 0) continue;
        const next = evaluateCriticallyDampedSpring(value, speed, target, elapsed);
        now[part] = next.settled ? { value: target, speed: 0, target } : { value: next.value, speed: next.velocity, target };
        moving ||= !next.settled;
      }
      if (!moving) {
        settle();
        return;
      }
      draw();
      now.frame = requestAnimationFrame(step);
    };
    now.last = performance.now();
    now.frame = requestAnimationFrame(step);
    tell();
  }, [draw, tell]);
  useEffect(() => () => cancelAnimationFrame(motion.current.frame), []);

  // 패널의 폭은 콘솔에서처럼 사람이 끌어 정한다. 여기서는 재기만 한다.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => {
      const layer = panel.querySelector<HTMLElement>('.panel-fade-layer[data-hidden="false"] [data-objective-panel-split]');
      if (layer && layer.offsetWidth > 0) setPanelWidth(layer.offsetWidth);
    };
    const sizes = new ResizeObserver(measure);
    const watch = (): void => {
      sizes.disconnect();
      for (const split of panel.querySelectorAll("[data-objective-panel-split]")) sizes.observe(split);
      measure();
    };
    const changes = new MutationObserver(watch);
    changes.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-hidden"] });
    watch();
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, []);

  // 창이 화면에 오른 뒤에 나온다. 닫는 것은 기다리지 않는다.
  const ready = panelWidth > 0;
  useLayoutEffect(() => {
    const now = motion.current;
    if (!open) {
      if (now.panel.target === 0 && now.panel.value === 0) {
        if (owner === null) run();
        else tell();
        return undefined;
      }
      now.panel = { ...now.panel, target: 0 };
      now.chat = { ...now.chat, target: 0 };
      run();
      return undefined;
    }
    if (!ready || now.panel.target === 1) return undefined;
    draw();
    const start = (): void => {
      now.panel = { ...now.panel, target: 1 };
      now.chat = { ...now.chat, target: commanderRef.current ? 1 : 0 };
      run();
    };
    if (now.panel.value > 0) {
      start();
      return undefined;
    }
    tell();
    return waitPresentedThen(document.body, start, SHOW_LIMIT_MS);
  }, [draw, open, owner, ready, run, tell]);

  useLayoutEffect(() => {
    commanderRef.current = commander;
    const now = motion.current;
    const target = open && commander ? 1 : 0;
    if (now.panel.target === 0 || now.chat.target === target) return;
    now.chat = { ...now.chat, target };
    run();
  }, [commander, open, run]);

  // 폭을 끌거나 메뉴를 펼치면 누를 수 있는 자리가 바뀐다.
  useLayoutEffect(() => { draw(); if (motion.current.panel.target === 1) tell(); }, [draw, panelWidth, tell]);
  useEffect(() => {
    if (!open) return undefined;
    let frame = 0;
    const later = (): void => { frame ||= requestAnimationFrame(() => { frame = 0; if (motion.current.panel.target === 1) tell(); }); };
    const popups = new MutationObserver(later);
    if (popupRoot) popups.observe(popupRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    globalThis.addEventListener("resize", later);
    return () => {
      popups.disconnect();
      globalThis.removeEventListener("resize", later);
      cancelAnimationFrame(frame);
    };
  }, [open, popupRoot, tell]);

  // ── 닫는 규칙 ──
  const close = useCallback(() => onShape({ rects: [], width: 0, close: true }), [onShape]);
  useEffect(() => {
    if (!open) return undefined;
    // 패널보다 먼저 듣는다. 목록에서 누른 Esc가 패널을 닫지 않게 하고, 펴 둔 대화부터 접는다.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (!root.contains(document.activeElement) && document.activeElement !== document.body) return;
      if ((popupRoot?.childElementCount ?? 0) > 0 || root.querySelector(OPEN_LISTS)) return;
      const list = panelRef.current?.querySelector('.panel-fade-layer[data-hidden="false"] [data-panel-mode="list"]');
      if (!commanderRef.current && !list) return;
      event.preventDefault();
      event.stopPropagation();
      if (commanderRef.current) setCommander(null);
    };
    globalThis.addEventListener("keydown", onKeyDown, true);
    return () => globalThis.removeEventListener("keydown", onKeyDown, true);
  }, [open, popupRoot, root]);
  useEffect(() => {
    const panel = panelRef.current;
    if (!commander || !panel) return undefined;
    // 상세에서 목록으로 돌아가면 그 상세에서 편 대화도 접는다.
    const changes = new MutationObserver(() => {
      if (panel.querySelector('.panel-fade-layer[data-hidden="false"] [data-panel-mode="list"]')) setCommander(null);
    });
    changes.observe(panel, { subtree: true, attributes: true, attributeFilter: ["data-panel-mode"] });
    return () => changes.disconnect();
  }, [commander]);

  // ── 패널에서 나가는 길 ──
  const toggleCommander = useCallback((objectiveId: string) => setCommander((current) => current === objectiveId ? null : objectiveId), []);
  const showCommodore = useCallback((commodoreId: string) => {
    const server = serverOfCommodore(commodoreId) ?? lead;
    if (server) onShape({ rects: [], width: 0, commodore: { connectionId: server.id, commodoreId } });
  }, [lead, onShape]);
  const companion = shell.companion;
  // 태스크포스는 바탕화면에 서지 않는다. 고른 단체방을 그대로 콘솔에서 연다.
  const openRoom = useCallback((taskforceId: string, seq?: number) => {
    openTaskforce(taskforceId, seq === undefined ? {} : { requestSeq: seq });
    host.onTalk({ type: "chat" });
  }, [host]);
  const here = useMemo<InPlaceNavigation>(() => ({
    openObjective: toggleCommander,
    openObjectiveDetail: ({ objectiveId }) => toggleCommander(objectiveId),
    openCommodore: showCommodore,
    openTaskforce: openRoom,
  }), [openRoom, showCommodore, toggleCommander]);
  const navigation = useMemo<AdmiralNavigationOverrides>(() => ({
    openObjective: toggleCommander,
    openCommodore: showCommodore,
    openTaskforce: openRoom,
  }), [openRoom, showCommodore, toggleCommander]);
  const areaWidth = useSyncExternalStore(subscribeWidth, readWidth);
  const panelHost = useMemo<CommodorePanelHost>(() => ({
    open: true,
    setOpen: (next) => { if (!next) close(); },
    // 덮는 서랍은 목표를 열 때 스스로 닫히고 바깥을 막는다. 언제나 나란히 세운다.
    isDrawer: false,
    dockStageWidth: areaWidth,
    areaWidth,
    widthKey: ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY,
    openObjective: toggleCommander,
    openCommodore: showCommodore,
    openFlow: (searchQuery) => {
      void companion?.openFlow?.({ ...(shown.connectionId ? { connectionId: shown.connectionId } : {}), ...(shown.commodoreId ? { commodoreId: shown.commodoreId } : {}), searchQuery }).catch(() => undefined);
    },
  }), [areaWidth, close, companion, showCommodore, shown, toggleCommander]);

  // 「결정」과 「채팅에서 보고 보기」는 제독의 퀵 입력에서 이어진다.
  const { requestedAsk, requestedReport, transcript, olderReports } = admiral;
  const heard = useRef({ ask: requestedAsk?.nonce ?? 0, report: requestedReport?.nonce ?? 0 });
  useEffect(() => {
    const ask = requestedAsk?.nonce ?? 0;
    const report = requestedReport?.nonce ?? 0;
    const before = heard.current;
    heard.current = { ask, report };
    if (!open) return;
    if (requestedAsk && ask !== before.ask) {
      host.onTalk({ type: "pick", notice: { kind: "ask", id: `${requestedAsk.delegationId}:${requestedAsk.askId}` } });
    } else if (requestedReport && report !== before.report) {
      const entry = [...transcript, ...olderReports ?? []].find(({ seq }) => seq === requestedReport.seq);
      const id = entry?.kind === "text" ? entry.reportDelegationIds?.[0] : undefined;
      host.onTalk(id ? { type: "pick", notice: { kind: "review", id } } : { type: "chat" });
    }
  }, [host, olderReports, open, requestedAsk, requestedReport, transcript]);

  const readOwner = useCallback(() => shown.commodoreId
    ? serverOfCommodore(shown.commodoreId) ?? machines.find(({ id }) => id === shown.connectionId) ?? null
    : lead, [lead, machines, shown]);
  const machine = useSyncExternalStore(subscribeCommodoreList, readOwner, readOwner);
  const label = language === "ko" ? "바탕화면 옆 패널" : "Desktop side panel";

  return (
    <ConversationPresenceSurface.Provider value={open ? "companion" : null}>
      <InPlaceNavigationContext.Provider value={here}>
        <AdmiralNavigationContext.Provider value={navigation}>
          <CommodorePanelHostContext.Provider value={panelHost}>
            <div ref={boxRef} className="desktop-side-panel" role="complementary" aria-label={label} inert={!open || undefined} data-testid="desktop-side-panel" data-owner={key} style={{ visibility: "hidden" }}>
              <div ref={chatRef} className="desktop-side-chat" inert={!commander || undefined}>
                <PanelFadeSwitch>
                  {heldCommander ? <SideCommander key={heldCommander} objectiveId={heldCommander} language={language} onGone={() => setCommander(null)} /> : null}
                </PanelFadeSwitch>
              </div>
              <div ref={panelRef} className="desktop-side-owner" style={panelWidth ? { width: panelWidth } : undefined}>
                <PanelFadeSwitch>
                  <MachineScope key={key} machine={machine}>
                    {shown.commodoreId
                      ? <CommodoreObjectivePanel commodoreId={shown.commodoreId} theaterId={null} language={language} />
                      : <AdmiralActivityPanel language={language} />}
                  </MachineScope>
                </PanelFadeSwitch>
              </div>
            </div>
          </CommodorePanelHostContext.Provider>
        </AdmiralNavigationContext.Provider>
      </InPlaceNavigationContext.Provider>
    </ConversationPresenceSurface.Provider>
  );
}

const readWidth = (): number => globalThis.innerWidth;
function subscribeWidth(notify: () => void): () => void {
  globalThis.addEventListener("resize", notify);
  return () => globalThis.removeEventListener("resize", notify);
}

/** 지휘관 대화. 본문과 입력창, 위의 아바타와 이름표는 채팅창의 것 그대로다. 상대를 바꾸는 목록과 돌아가는 별은 두지 않는다. */
function SideCommander({ objectiveId, language, onGone }: { readonly objectiveId: string; readonly language: "en" | "ko"; readonly onGone: () => void }) {
  const lead = useFleetLead();
  const machine: ServerStore | null = findFleetObjective(objectiveId)?.server ?? lead;
  return <MachineScope machine={machine}><SideCommanderBody objectiveId={objectiveId} language={language} onGone={onGone} /></MachineScope>;
}

function SideCommanderBody({ objectiveId, language, onGone }: { readonly objectiveId: string; readonly language: "en" | "ko"; readonly onGone: () => void }) {
  const state = useConsoleState();
  const { objectiveRecordKinds } = useFeatureRegistry();
  const commander = useCompanionCommander(objectiveId, language);
  const session = useCommanderSession(commander);
  const accent = useAvatarAccent(objectiveRecordAvatarKey(objectiveId));
  const record = objectiveRecordsIncludingNested(state).find(({ id }) => id === objectiveId) ?? null;
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const memberId = state.nestedBodySelection[objectiveId] ?? null;
  return (
    <div ref={setColumn} className="desktop-side-commander companion-chat-body conversation-column companion-admiral has-partner has-avatar-header" style={accent ?? undefined}>
      {commander && session ? (
        <div className="companion-partner-host">
          <div className="companion-partner conversation-avatar-header">
            <span className="companion-partner-avatar"><span className="companion-partner-face"><CommanderFace commander={commander} size={80} /></span></span>
            <AvatarContextPill session={session} avatarKey={objectiveRecordAvatarKey(objectiveId)} titleTone titleMark={<SwarmGlyph mode={commander.mode} />} />
          </div>
        </div>
      ) : null}
      <ContextRailHost scope={{ kind: "objective", objectiveId, bodyObjectiveId: memberId ?? objectiveId }} headerSessionId={session?.id} hidden>
        <ConversationDockHost.Provider value={column}>
          {record ? (
            <ObjectiveContent
              unified
              bodyOnly
              ownerId={commander?.commodoreId ?? null}
              memberId={memberId}
              state={state}
              objectiveRecord={record}
              language={language}
              objectiveRecordKinds={objectiveRecordKinds}
              onClose={onGone}
              browserSurfaceOpen={false}
              suppressContextRail
              tools={noTools}
            />
          ) : (
            <div className="conversation-body is-surface companion-commander-layer">
              <FreshCommanderBody objectiveId={objectiveId} language={language} onGone={onGone} />
            </div>
          )}
        </ConversationDockHost.Provider>
      </ContextRailHost>
    </div>
  );
}

const noTools = () => null;
