import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ChevronGlyph, PlusGlyph } from "@fleet-console/ui/react";
import type { PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";

import { AddServerForm, StoppedCardServerSwitcher } from "../../app/connection-status-card.js";
import { useOptionalActiveServerStore, useScreenSlots, useServerRegistry, useOptionalSlotValue } from "../../runtime/screen-context.js";
import { cardDraftKey, getQuickDraft } from "../../../../../features/workspace/client/command-board/command-board-store.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { AdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { useAdmiralSnapshot } from "../../../../../features/admiral/client/admiral-state.js";
import { CommodoreLinkNavigation } from "../../../../../features/commodore/client/commodore-link-navigation.js";
import { useCommodoreOpenUIPort } from "../../../../../features/commodore/client/openui-ports.js";
import { getT as getCommodoreT } from "../../../../../features/commodore/client/i18n/index.js";
import { CommodoreChatPane } from "../../../../../features/commodore/client/commodore-chat-pane.js";
import { CommodoreAvatar } from "../../../../../features/commodore/client/commodore-avatar.js";
import { useCommodoreMongleState } from "../../../../../features/commodore/client/commodore-header.js";
import { useCommodore } from "../../../../../features/commodore/client/commodore-state.js";
import { CommodoreCreateDialog } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { commodoreSectionLabel, useCommodoreList, useCommodoreListLoaded, useSidebarOrder } from "../../../../../features/commodore/client/commodore-list.js";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useAllObjectives } from "../../../../../features/objectives/client/objectives-state.js";
import { liveObjectiveEntityState, objectiveEntityBadge } from "../../../../../features/objectives/client/objective-status-chip.js";
import { CommandBoardCardSheet } from "../../../../../features/workspace/client/command-board/command-board-card-sheet.js";
import { useAvatarAccent } from "../../../../../features/workspace/client/avatar-accent.js";
import { MobileRegister } from "./mobile-register.js";
import { MobileAdmiral } from "./mobile-admiral.js";
import "./mobile.css";
import { MobileTurn, goalTitle } from "./mobile-turn.js";

type Page = { kind: "admiral" } | { kind: "commodore" | "objective"; id: string };
interface Entry {
  page: Page;
  menu?: boolean;
  chat?: boolean;
  deck?: boolean;
  turn?: boolean;
  ask?: { askId: string; nonce: number };
  decision?: PersonHoldTarget;
  restored?: boolean;
}
function pageKey(page: Page): string {
  return page.kind === "admiral" ? page.kind : page.kind + ":" + page.id;
}
const home: Page = { kind: "admiral" };
const wide = matchMedia("(min-width: 540px)");
function subscribeWidth(change: () => void) {
  wide.addEventListener("change", change);
  return () => wide.removeEventListener("change", change);
}
const isWide = () => wide.matches;

function Face({ id, size }: { id: string; size: number }) {
  const state = useCommodoreMongleState(id);
  return <CommodoreAvatar commodoreId={id} size={size} state={state} label="" decorative />;
}

function ReplyCount({ id }: { id: string }) {
  const t = useT();
  const { view } = useCommodore(id);
  const count = view?.state.asks?.filter(ask => !ask.settled).length ?? 0;
  return count ? <small className="mobile-replies">{t("mobile.needsReply", { count })}</small> : null;
}

function RoomTitle({ name }: { name: string }) {
  const [expanded, setExpanded] = useState(false);
  const t = useT();
  const chars = Array.from(name);
  if (chars.length <= 10) return <span>{name}</span>;
  return (
    <button className="mobile-room-title" aria-expanded={expanded}
      aria-label={name} title={t("mobile.showName")} onClick={() => setExpanded(value => !value)}>
      {expanded ? name : <><span>{chars.slice(0, -5).join("")}</span><span>{chars.slice(-5).join("")}</span></>}
    </button>
  );
}

function CommodoreChat({ id, openObjective, openCommodore, ask }: {
  ask: Entry["ask"];
  id: string; openObjective: (id: string) => void; openCommodore: (id: string) => void;
}) {
  const language = useConsoleLocale();
  const openUIOpen = useCommodoreOpenUIPort(id, openObjective, openCommodore);
  const owner = useCommodoreList().find(entry => entry.commodoreId === id);
  return (
    <CommodoreChatPane commodoreId={id} language={language} openUIOpen={openUIOpen} boardAsk={ask}
      onOpenReportObjective={openObjective}
      beforeComposer={owner && <MobileRegister key={id} owner={owner} openObjective={openObjective} />}
      openBoardAction={{
        label: getCommodoreT(language)("commodore.trail.open"),
        open: entry => { if (entry.objectiveId) openObjective(entry.objectiveId); },
      }}
    />
  );
}

export default function MobileConsole() {
  const language = useConsoleLocale();
  const t = useT();
  const admiral = t("mobile.admiral");
  const commodore = t("mobile.commodore");
  const back = t("mobile.back");
  const listed = useCommodoreList();
  const sidebarOrder = useSidebarOrder();
  const owners = useMemo(() => {
    const ranks = new Map(sidebarOrder.map((id, index) => [id, index]));
    const rank = (id: string) => ranks.get(id) ?? sidebarOrder.length;
    return [...listed].sort((a, b) => rank(a.commodoreId) - rank(b.commodoreId));
  }, [listed, sidebarOrder]);
  const loaded = useCommodoreListLoaded();
  const [creating, setCreating] = useState(false);
  const goals = useAllObjectives();
  const star = useAdmiralSnapshot().state?.star.state ?? "idle";
  const location = useLocation();
  const navigate = useNavigate();
  const returning = useNavigationType() === "POP";
  const entry: Entry | undefined = location.state?.mobile;
  const page = entry?.page ?? home;
  const split = useSyncExternalStore(subscribeWidth, isWide);
  const menu = !!entry?.menu && !split;
  const drawer = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const selectedGoal = page.kind === "objective" ? goals.find(g => g.id === page.id) : null;
  const server = useOptionalActiveServerStore();
  const registry = useServerRegistry();
  const qr = useScreenSlots().connections.manage?.scanAccessLink;
  const serverLabel = useOptionalSlotValue(server?.connection.label ?? null, "");
  const [pairing, setPairing] = useState(false);
  const chat = selectedGoal ? getQuickDraft(cardDraftKey(selectedGoal.commodoreId, selectedGoal.id), server).drawer : null;

  // Keep the existing objective chat draft and scroll state. Only its visibility is a history step.
  useLayoutEffect(() => {
    if (!chat || !entry) return;
    const open = !!entry.chat;
    if (chat.read().open !== open) chat.setOpen(open);
    return chat.subscribe(() => {
      if (chat.read().open === open) return;
      if (open && entry.restored) {
        navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: { mobile: { ...entry, restored: false, chat: false } } });
      } else if (open) navigate(-1);
      else navigate({ pathname: location.pathname, search: location.search }, { state: { mobile: { ...entry, chat: true } } });
    });
  }, [chat, entry, location.pathname, location.search, navigate]);

  const owner = page.kind === "commodore" ? owners.find(o => o.commodoreId === page.id) : null;
  const accent = useAvatarAccent(owner ? commodoreAvatarKey(owner.commodoreId) : null);
  const grouped = new Map<string, (typeof goals)[number][]>();
  for (const goal of goals) {
    const list = grouped.get(goal.commodoreId) ?? [];
    list.push(goal);
    grouped.set(goal.commodoreId, list);
  }
  const show = (next: Page, open = false, askId?: string, decision?: PersonHoldTarget) => {
    if (!open && !askId && !entry?.turn && pageKey(page) === pageKey(next)) {
      if (menu) navigate(-1);
      return;
    }
    const previous = next.kind === "objective" && goals.find(goal => goal.id === next.id);
    const restored = !decision && !!previous && getQuickDraft(cardDraftKey(previous.commodoreId, previous.id), server).drawer.read().open;
    const mobile: Entry = { page: next, menu: open,
      ...(decision && { decision }),
      ...(askId && { ask: { askId, nonce: Date.now() } }),
      ...(restored && { chat: true, restored: true }),
    };
    navigate({ pathname: location.pathname, search: location.search }, { state: { mobile }, replace: menu });
  };
  const goBack = () => navigate(-1);
  const deck = !!entry?.deck;
  const showDeck = useCallback((on: boolean) => {
    if (on === deck) return;
    if (on) navigate({ pathname: location.pathname, search: location.search }, { state: { mobile: { page: home, deck: true } } });
    else navigate(-1);
  }, [deck, location.pathname, location.search, navigate]);
  const openObjective = (id: string) => show({ kind: "objective", id });
  const openCommodore = (id: string) => show({ kind: "commodore", id });
  const navigation = {
    openCommodore, openObjective,
    createFirstCommodore: loaded && !owners.length ? { label: t("mobile.createFirst"), open: () => setCreating(true) } : undefined,
  };

  useLayoutEffect(() => {
    if (split) drawer.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [split, page.kind, owner?.commodoreId, selectedGoal?.id]);

  // Fold the drawer into the permanent list without leaving a ghost Back step.
  useEffect(() => {
    if (split && entry?.menu) navigate(-1);
  }, [split, entry, navigate]);
  useEffect(() => {
    if (!menu) return;
    const opener = menuButton.current;
    const list = drawer.current;
    const target = list?.querySelector<HTMLElement>('[aria-current="true"]') ?? list?.querySelector("button");
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
    return () => opener?.focus({ preventScroll: true });
  }, [menu]);

  return (
    <div className="mobile-console" data-split={split} data-menu={menu}
      onKeyDown={event => {
        if (event.key === "Escape" && menu) { event.stopPropagation(); goBack(); }
      }}>
      <nav className="mobile-list" ref={drawer} inert={!split && !menu} aria-label={t("mobile.navigation")}>
        {qr && server ? <>
          <button type="button" className="mobile-brand mobile-host" aria-expanded={pairing}
            onClick={() => setPairing(!pairing)}>
            <span>{serverLabel || "Fleet"}</span><ChevronGlyph direction={pairing ? "up" : "down"} />
          </button>
          {pairing && <div className="mobile-pair">
            <StoppedCardServerSwitcher currentId={server.id} />
            <AddServerForm submitLabel={t("screen.empty.addSubmit")} placeholder={t("screen.empty.addPlaceholder")}
              onAdded={id => { setPairing(false); registry.select(id); }} />
          </div>}
        </> : <div className="mobile-brand">Fleet</div>}
        <button className="mobile-row" aria-current={page.kind === "admiral"} onClick={() => show(home)}>
          <AdmiralAvatar size={34} state={star} decorative />{admiral}
        </button>
        <div className="mobile-section">
          {commodore}
          <button className="mobile-icon" aria-label={t("mobile.add")} onClick={() => setCreating(true)}><PlusGlyph /></button>
        </div>
        {owners.map(o => (
          <div key={o.commodoreId} className="mobile-owner">
            <button className="mobile-row" aria-current={owner === o} onClick={() => openCommodore(o.commodoreId)}>
              <Face id={o.commodoreId} size={30} /><span>{commodoreSectionLabel(o, commodore)}<ReplyCount id={o.commodoreId} /></span>
            </button>
            {grouped.get(o.commodoreId)?.map(g => {
              const title = goalTitle(g.title, commodoreSectionLabel(o, commodore));
              const status = liveObjectiveEntityState(g);
              const { badge } = objectiveEntityBadge(g, status, language);
              return (
                <button key={g.id} className="mobile-row mobile-goal" aria-current={page.kind === "objective" && page.id === g.id}
                  onClick={() => openObjective(g.id)}>
                  <span><SwarmGlyph mode={g.executionMode} />{title}
                    <small data-status={status}>
                      {livePersonHold(g, "criteria") ? t("mobile.criteria") : badge ?? t("mobile.fresh")}
                      {g.done && <time dateTime={new Date(g.done.at).toISOString()}> · {new Date(g.done.at).toLocaleString(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <button className="mobile-shade" aria-label={t("mobile.close")} inert={!menu} onClick={goBack} />
      <section className="mobile-pane" inert={menu} style={accent}>
        {page.kind !== "objective" && (
          <header className="mobile-top">
            {page.kind === "commodore" && <button className="mobile-icon" aria-label={back} onClick={goBack}><ChevronGlyph direction="left" /></button>}
            {!split && <button className="mobile-icon mobile-menu" ref={menuButton} aria-label={t("mobile.open")} onClick={() => show(page, true)}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 8h18M3 16h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>}
            <h1>
              {owner && <Face id={owner.commodoreId} size={27} />}
              {owner ? <RoomTitle key={owner.commodoreId} name={commodoreSectionLabel(owner, commodore)} /> :
                <span>{page.kind === "admiral" ? admiral : commodore}</span>}
            </h1>
          </header>
        )}
        <div className="mobile-content" key={pageKey(page)} data-back={returning}>
          <CommodoreLinkNavigation.Provider value={navigation}>
            {page.kind === "admiral" ? (
              <MobileAdmiral navigation={navigation} planning={deck} onPlanning={showDeck} />
            ) : page.kind === "commodore" ? (
              loaded && !owner ? <p role="status">{t("mobile.unavailable")}</p> :
              <CommodoreChat id={page.id} {...navigation} ask={entry?.ask} />
            ) : (
              <CommandBoardCardSheet objectiveId={page.id} language={language} onClose={goBack} hideWorldShortcut
                {...(entry?.decision && { decisionTarget: entry.decision })}
                backLabel={back} onOpenObjective={null} expandBrief resolveTimeline
                {...(selectedGoal && { onOpenCommodore: () => openCommodore(selectedGoal.commodoreId) })}
                onSelectObjective={id => { openObjective(id); return true; }} />
            )}
          </CommodoreLinkNavigation.Provider>
        </div>
        {!!owners.length && !deck && <MobileTurn
          key={server?.id} owners={owners} goals={goals} open={!!entry?.turn}
          show={() => navigate({ pathname: location.pathname, search: location.search }, { state: { mobile: { ...entry, page, turn: true } } })}
          close={goBack} onRoom={(id, askId) => show({ kind: "commodore", id }, false, askId)} onGoal={(id, target) => show({ kind: "objective", id }, false, undefined, target)}
        />}
      </section>
      {creating && <CommodoreCreateDialog onClose={() => setCreating(false)} onCreated={openCommodore} />}
    </div>
  );
}
