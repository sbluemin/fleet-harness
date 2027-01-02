import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { getFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { fillCommodoreComposerDraft } from "../../../commodore/client/commodore-inbox-section.js";
import { SpeakerMark } from "../../../execution/client/agent/chat/group/speaker-mark.js";
import { setFleetFeedView, useFleetFeedPrefs } from "../../../fleet-feed/client/feed-prefs.js";
import { useFleetFeedReadAt } from "../../../fleet-feed/client/feed-reads.js";
import { subscribeUnreadCommodores, unreadCommodores } from "../../../commodore/client/commodore-reads.js";
import { useFleetFeed } from "../../../fleet-feed/client/feed-source.js";
import { fleetFeedViewName, FleetFeedViewPicker } from "../../../fleet-feed/client/feed-view-picker.js";
import type { FleetFeedComposerProps, FleetFeedGroup } from "../../../fleet-feed/client/fleet-feed-composer.js";
import { FleetFeedConversation } from "../../../fleet-feed/client/fleet-feed-conversation.js";
import { FleetFeedGlyph } from "../../../fleet-feed/client/identity.js";
import { FLEET_FEED_DRAFT_KEY } from "../../../fleet-feed/client/nav.js";
import type { FleetFeedTarget } from "../../../fleet-feed/shared/call.js";
import { FLEET_FEED_VIEWS, foldFleetFeed, isFleetFeedReply, selectFleetFeed, type FleetFeedEntry } from "../../../fleet-feed/shared/feed.js";
import type { WorldActorSpec } from "../../shared/world-types.js";
import type { WorldUniqueTheaterEntry } from "../../shared/world-theater-aggregation.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playSend } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { activateChat, consumeChatMention, deactivateChat, setAmbientChatCollapsed, useAmbientChatCollapsed, useWorldStore } from "../world-store.js";
import { PageFace } from "./fleet/page-parts.js";
import { KitButton, KitCount, KitField, KitSeg } from "./kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";
import "./world-talk.css";
import "./world-feed.css";

/** 월드에서만 달라지는 겉모습. 볼 것은 콘솔, 바탕화면과 함께 쓰는 `feed-prefs.ts`에 있다. */
interface FeedLook {
  readonly backdrop: "ghost" | "soft" | "solid";
  readonly expanded: boolean;
  readonly customWidth: number | null;
  readonly customHeight: number | null;
}
const LOOK_KEY = "fleet.theWorld.chatPrefs.v3";
const BACKDROPS = ["ghost", "soft", "solid"] as const;
const SIZE = { width: 440, height: 384, tall: 600, minWidth: 340, maxWidth: 1120, minHeight: 240, maxHeight: 760 } as const;
/** 오른쪽 아래 지도가 지키는 자리. */
const MAP_ROOM = 176;
/** 비치는 말은 이만큼 뒤에 옅어진다. */
const FADE_MS = 10_000;
const COMPOSER_FRAMES = 30;

function loadLook(): FeedLook {
  try {
    const saved = JSON.parse(getOptionalScreenStorage()?.device.get(LOOK_KEY) ?? "{}") as Partial<FeedLook>;
    const size = (value: unknown, min: number, max: number): number | null =>
      typeof value === "number" && Number.isFinite(value) ? Math.round(Math.max(min, Math.min(max, value))) : null;
    return {
      backdrop: BACKDROPS.find((one) => one === saved.backdrop) ?? "soft",
      expanded: saved.expanded === true,
      customWidth: size(saved.customWidth, SIZE.minWidth, SIZE.maxWidth),
      customHeight: size(saved.customHeight, SIZE.minHeight, SIZE.maxHeight),
    };
  } catch {
    return { backdrop: "soft", expanded: false, customWidth: null, customHeight: null };
  }
}

interface FeedCommand {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly arg?: string;
  readonly icon: WorldIconName;
  readonly desc: TheWorldMessageKey;
}
const COMMANDS: readonly FeedCommand[] = [
  { id: "warp", aliases: ["tp", "go", "이동"], arg: "[target]", icon: "compass", desc: "theWorld.chat.slash.warp" },
  { id: "rally", aliases: ["소집"], icon: "rally", desc: "theWorld.chat.slash.rally" },
  { id: "quests", aliases: ["quest", "qb", "퀘스트"], icon: "questBoard", desc: "theWorld.chat.slash.quests" },
  { id: "warroom", aliases: ["wr", "상황실"], icon: "warRoom", desc: "theWorld.chat.slash.warroom" },
  { id: "mail", aliases: ["mailbox", "우체통"], icon: "mail", desc: "theWorld.chat.slash.mail" },
  { id: "gazette", aliases: ["news", "일보"], icon: "gazette", desc: "theWorld.chat.slash.gazette" },
  { id: "focus", aliases: ["timer", "집중"], arg: "[15|25|50]", icon: "clock", desc: "theWorld.chat.slash.focus" },
  { id: "fly", aliases: ["flight", "비행"], icon: "mapOverview", desc: "theWorld.chat.slash.fly" },
  { id: "cinema", aliases: ["관전"], icon: "cinema", desc: "theWorld.chat.slash.cinema" },
  { id: "weather", aliases: ["날씨"], arg: "[clear|sakura|rain|snow]", icon: "weather", desc: "theWorld.chat.slash.weather" },
  { id: "time", aliases: ["시간"], arg: "[auto|day|sunset|night]", icon: "sun", desc: "theWorld.chat.slash.time" },
  { id: "console", aliases: ["exit", "콘솔"], icon: "portalExit", desc: "theWorld.chat.slash.console" },
];
const PHRASES = [
  ["theWorld.chat.quickBriefingLabel", "theWorld.chat.quickBriefingText"],
  ["theWorld.chat.quickGoalsLabel", "theWorld.chat.quickGoalsText"],
  ["theWorld.chat.quickRoutineLabel", "theWorld.chat.quickRoutineText"],
] as const satisfies readonly (readonly [TheWorldMessageKey, TheWorldMessageKey])[];

/** 월드에 선 사람을 전체 채팅이 부르는 상대로 옮긴다. */
function targetOfActor(actor: WorldActorSpec | null | undefined): FleetFeedTarget | null {
  if (!actor) return null;
  if (actor.role === "commodore") return actor.commodoreId ? { kind: "commodore", commodoreId: actor.commodoreId, name: actor.name } : null;
  const root = actor.rootObjectiveId ?? actor.objectiveId;
  if (!root) return null;
  return { kind: "crew", objectiveId: root, ...(actor.role === "member" && actor.objectiveId && actor.objectiveId !== root ? { memberId: actor.objectiveId } : {}), name: actor.name };
}

const oneLine = (text: string): string => text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();

/**
 * 월드의 전체 채팅. 대화는 콘솔, 바탕화면과 같은 `FleetFeedConversation`이고, 여기에는 월드의 자리와 크기, 접었을 때 비치는 말, `/` 명령만 있다.
 * 접혀 있으면 마지막 두 마디와 「말하기」만 보이고, Enter나 그 말을 누르면 펼쳐진다.
 */
export const WorldFeed = memo(function WorldFeed({ actors, sharedTheaters, deps, hidden = false, onOpenSpeaker, onCommand }: {
  readonly actors: readonly WorldActorSpec[];
  /** 여러 사령관이 함께 맡은 구역. 이름으로 부르면 맡은 사람 모두가 듣는다. */
  readonly sharedTheaters: readonly WorldUniqueTheaterEntry[];
  readonly deps: TheWorldClientDeps;
  readonly hidden?: boolean | undefined;
  readonly onOpenSpeaker: (target: FleetFeedTarget) => void;
  readonly onCommand: (command: string, arg: string) => boolean;
}) {
  const language = deps.commodore.language() === "ko" ? "ko" : "en";
  const t = getWorldT(language);
  const store = useWorldStore();
  const open = store.chatActive && !hidden;
  const actorsById = useMemo(() => new Map(actors.map((actor) => [actor.id, actor])), [actors]);

  // 다른 화면에서 「이 사람에게 말하기」로 왔으면 그 사람이 듣는다. 여럿이면 글머리에서 부른다.
  const [called, setCalled] = useState<FleetFeedTarget | null>(null);
  const mention = store.pendingChatMention;
  useEffect(() => {
    if (!mention) return;
    const targets = (mention.actorIds ?? [mention.actorId]).flatMap((id) => targetOfActor(actorsById.get(id)) ?? []);
    const names = targets.length > 1 ? targets.map((target) => `@${"name" in target ? target.name : ""}`).join(" ") : "";
    setCalled(targets.length === 1 ? targets[0]! : null);
    const words = [names, mention.prefillText].filter(Boolean).join(" ");
    if (words) fillCommodoreComposerDraft(FLEET_FEED_DRAFT_KEY, names ? `${words} ` : words, { preserveExisting: mention.appendDraft === true, server: getFleetLead() });
    consumeChatMention(mention.nonce);
  }, [actorsById, mention]);
  useEffect(() => { if (!store.chatActive) setCalled(null); }, [store.chatActive]);

  const groups = useMemo(() => ({
    title: t("theWorld.talk2.zones"),
    items: sharedTheaters.map(({ theaterId, label, owners }): FleetFeedGroup => {
      const members = [...new Map(owners.map(({ commodoreId, commodoreName }) => [commodoreId, { kind: "commodore" as const, commodoreId, name: commodoreName }])).values()];
      return { id: theaterId, name: label, note: members.map(({ name }) => name).join(", "), members };
    }),
  }), [sharedTheaters, t]);

  return open
    ? <FeedPanel groups={groups} language={language} t={t} listener={called ?? targetOfActor(store.nearActorId ? actorsById.get(store.nearActorId) : null)} mapOpen={store.minimapMode === "expanded"}
        onSent={() => { playSend(); setCalled(null); }} onOpenSpeaker={onOpenSpeaker} onCommand={onCommand} />
    : <FeedGlance language={language} t={t} actorsById={actorsById} hidden={hidden} />;
});

type WorldT = ReturnType<typeof getWorldT>;

/** 접혀 있을 때. 마지막 두 마디가 비치고 잠시 뒤 옅어진다. */
function FeedGlance({ language, t, actorsById, hidden }: {
  readonly language: "ko" | "en";
  readonly t: WorldT;
  readonly actorsById: ReadonlyMap<string, WorldActorSpec>;
  readonly hidden: boolean;
}) {
  const feed = useFleetFeed();
  const { filters } = useFleetFeedPrefs();
  const readAt = useFleetFeedReadAt();
  const quiet = useAmbientChatCollapsed();
  const talk = useMemo(() => selectFleetFeed(foldFleetFeed(feed.entries), { filters, view: "chat" }), [feed.entries, filters]);
  // 그 사령관과의 대화에서 이미 읽은 말은 새 말이 아니다.
  const waiting = useSyncExternalStore(subscribeUnreadCommodores, unreadCommodores, unreadCommodores).split(",");
  const fresh = talk.filter((entry) => isFleetFeedReply(entry) && entry.at > readAt && (!entry.commodoreId || entry.rootObjectiveId || waiting.includes(entry.commodoreId))).length;
  const lines = quiet ? [] : talk.slice(-2);
  const lastId = lines.at(-1)?.id;
  const [faded, setFaded] = useState(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    setFaded(false);
    if (hidden || held || !lastId) return undefined;
    const timer = window.setTimeout(() => setFaded(true), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [held, hidden, lastId]);

  return (
    <div className="twk twk-feed-dock" hidden={hidden} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onPointerDown={(event) => event.stopPropagation()}>
      {lines.length > 0 ? (
        <div className={`twk-feed-lines${faded ? " is-faded" : ""}`} aria-live="off">
          {lines.map((entry) => (
            <button key={entry.id} type="button" className="twk-feed-line" onClick={activateChat}>
              <GlanceFace entry={entry} actor={actorsById.get(entry.actorId)} />
              <b>{entry.kind === "player" ? t("theWorld.talk2.me") : entry.actorName}</b>
              <span className="twk-one">{oneLine(entry.text)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="twk-bar twk-feed-open">
        <button type="button" className="twk-btn" data-testid="world-feed-open" aria-label={t("theWorld.talk2.openAria", { name: t("theWorld.talk2.name") })} title={t("theWorld.talk2.name")} onClick={activateChat}>
          <FleetFeedGlyph size={18} />
          {t("theWorld.talk2.say")}
          <kbd className="twk-key">Enter</kbd>
          {fresh > 0 ? <KitCount label={t("theWorld.talk2.fresh", { count: fresh })}>{fresh > 99 ? "99+" : fresh}</KitCount> : null}
        </button>
        <KitButton size="sm" icon={quiet ? "chevronUp" : "chevronDown"} label={t(quiet ? "theWorld.talk2.showLines" : "theWorld.talk2.hideLines")} onClick={() => setAmbientChatCollapsed(!quiet)} />
      </div>
    </div>
  );
}

function GlanceFace({ entry, actor }: { readonly entry: FleetFeedEntry; readonly actor: WorldActorSpec | undefined }) {
  const { hat, tone, cape } = useWorldStore().admiralStyle;
  // 월드에서 나는 제독이다.
  if (entry.kind === "player") return <AdmiralAvatar state="idle" hat={hat} tone={tone} cape={cape} size={22} decorative />;
  if (actor) return <PageFace actor={actor} size={22} />;
  return entry.speaker ? <SpeakerMark speaker={entry.speaker} size="sm" /> : <WorldIcon name="chat" size={16} />;
}

/** 펼쳤을 때. 머리에서 볼 것을 바꾸고 찾고, 오른쪽 위 모서리를 끌어 크기를 바꾼다. */
function FeedPanel({ groups, language, t, listener, mapOpen, onSent, onOpenSpeaker, onCommand }: {
  readonly groups: NonNullable<FleetFeedComposerProps["groups"]>;
  readonly language: "ko" | "en";
  readonly t: WorldT;
  readonly listener: FleetFeedTarget | null;
  /** 큰 지도가 위에 떠 있으면 Esc는 지도부터 닫는다. */
  readonly mapOpen: boolean;
  readonly onSent: () => void;
  readonly onOpenSpeaker: (target: FleetFeedTarget) => void;
  readonly onCommand: (command: string, arg: string) => boolean;
}) {
  const { view } = useFleetFeedPrefs();
  const [look, setLook] = useState(loadLook);
  const [query, setQuery] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const pickerButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    try { getOptionalScreenStorage()?.device.set(LOOK_KEY, JSON.stringify(look)); } catch { /* 저장소가 막혀 있어도 이 화면에서는 고른 대로 보인다. */ }
  }, [look]);

  const focusComposer = useCallback((): (() => void) => {
    let frame = 0;
    let left = COMPOSER_FRAMES;
    const find = (): void => {
      const field = panelRef.current?.querySelector<HTMLElement>('.fleet-feed-foot :is([contenteditable="true"], textarea)');
      field?.focus({ preventScroll: true });
      if (field && document.activeElement === field) return;
      if (--left > 0) frame = window.requestAnimationFrame(find);
    };
    frame = window.requestAnimationFrame(find);
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => focusComposer(), [focusComposer]);
  useLayoutEffect(() => { if (query !== null) searchRef.current?.focus({ preventScroll: true }); }, [query === null]);

  const endSearch = (): void => {
    setQuery(null);
    focusComposer();
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || document.documentElement.hasAttribute("data-modal-open")) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.code !== "KeyF") return;
      event.preventDefault();
      event.stopPropagation();
      setPicking(false);
      setQuery((current) => current ?? "");
      searchRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  usePopupDismiss({ open: true, enabled: !mapOpen, surfaceRef: panelRef, dismissOnOutsidePointer: false, outsidePolicy: "topmost", onDismiss: deactivateChat });
  usePopupDismiss({
    open: query !== null, surfaceRef: searchRef, dismissOnOutsidePointer: false, outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape" && query) setQuery("");
      else if (reason === "escape") endSearch();
      else setQuery(null);
    },
  });
  usePopupDismiss({
    open: picking, surfaceRef: pickerRef, anchorRefs: [pickerButtonRef], outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setPicking(false);
      if (reason === "escape") focusComposer();
    },
  });

  const resize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const panel = panelRef.current;
    // 바로 위 협업 표시는 display: contents라서 패널의 배치 기준인 월드를 잰다.
    const room = panel?.offsetParent;
    if (event.button !== 0 || !panel || !room?.clientWidth || !room.clientHeight) return;
    event.preventDefault();
    const grip = event.currentTarget;
    const from = { x: event.clientX, y: event.clientY, width: panel.offsetWidth, height: panel.offsetHeight };
    const scale = room.getBoundingClientRect().width / room.clientWidth;
    const most = {
      width: Math.max(SIZE.minWidth, Math.min(SIZE.maxWidth, room.clientWidth - panel.offsetLeft - MAP_ROOM)),
      height: Math.max(SIZE.minHeight, Math.min(SIZE.maxHeight, room.clientHeight - 72)),
    };
    grip.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent): void => setLook((current) => ({
      ...current,
      customWidth: Math.round(Math.max(SIZE.minWidth, Math.min(most.width, from.width + (next.clientX - from.x) / scale))),
      customHeight: Math.round(Math.max(SIZE.minHeight, Math.min(most.height, from.height - (next.clientY - from.y) / scale))),
    }));
    const end = (): void => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  };

  const commands = useMemo(() => ({
    title: t("theWorld.talk2.commands"),
    items: [
      ...PHRASES.map(([label, words]) => ({
        id: label, label: t(label), desc: t(words), icon: <WorldIcon name="chat" size={14} tone="inherit" />,
        run: () => fillCommodoreComposerDraft(FLEET_FEED_DRAFT_KEY, t(words), { server: getFleetLead() }),
      })),
      ...COMMANDS.map(({ id, aliases, arg, icon, desc }) => ({
        id, aliases, label: arg ? `/${id} ${arg}` : `/${id}`, desc: t(desc), icon: <WorldIcon name={icon} size={14} tone="inherit" />, takesArgument: arg !== undefined,
        run: () => { if (onCommand(id, "")) deactivateChat(); },
      })),
    ],
  }), [onCommand, t]);
  const runTyped = (text: string): boolean => {
    const [word = "", ...rest] = text.slice(1).trim().split(/\s+/);
    const command = COMMANDS.find(({ id, aliases }) => id === word.toLowerCase() || aliases.includes(word.toLowerCase()));
    if (!command) return false;
    if (onCommand(command.id, rest.join(" "))) deactivateChat();
    return true;
  };

  const name = t("theWorld.talk2.name");
  return (
    <section
      ref={panelRef}
      className={`twk twk-pop twk-in twk-feed is-${look.backdrop}`}
      style={{ "--twk-feed-w": `${look.customWidth ?? SIZE.width}px`, "--twk-feed-h": `${look.customHeight ?? (look.expanded ? SIZE.tall : SIZE.height)}px` } as CSSProperties}
      role="dialog"
      aria-label={name}
      data-testid="world-feed"
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="twk-feed-grip" title={t("theWorld.talk2.resize")} aria-hidden="true" onPointerDown={resize} onDoubleClick={() => setLook((current) => ({ ...current, customWidth: null, customHeight: null }))} />
      <header className="twk-feed-head">
        {query === null ? (
          <>
            <h3>{name}</h3>
            <KitSeg label={t("theWorld.talk2.view")} value={view} options={FLEET_FEED_VIEWS.map((one) => ({ value: one, label: fleetFeedViewName(one, language) }))} onChange={setFleetFeedView} />
            <span className="twk-sp" />
            <KitButton size="sm" icon="search" label={t("theWorld.talk2.find")} onClick={() => { setPicking(false); setQuery(""); }} />
            <KitButton ref={pickerButtonRef} size="sm" icon="filter" label={t("theWorld.talk2.pick")} on={picking} aria-expanded={picking} onClick={() => setPicking((current) => !current)} />
            <KitButton size="sm" icon={look.expanded ? "collapse" : "expand"} label={t(look.expanded ? "theWorld.talk2.smaller" : "theWorld.talk2.larger")} onClick={() => setLook((current) => ({ ...current, expanded: !current.expanded, customHeight: null }))} />
            <KitButton size="sm" icon="chevronDown" label={t("theWorld.talk2.fold")} data-testid="world-feed-fold" onClick={deactivateChat} />
          </>
        ) : (
          <>
            <KitField ref={searchRef} value={query} onChange={setQuery} label={t("theWorld.talk2.findPlaceholder")} data-testid="world-feed-search" />
            <KitButton icon="close" label={t("theWorld.talk2.endFind")} onClick={endSearch} />
          </>
        )}
      </header>
      {picking ? (
        <div ref={pickerRef} className="twk-pop twk-in twk-feed-pick" role="dialog" aria-label={t("theWorld.talk2.pick")}>
          <FleetFeedViewPicker language={language} />
          <KitSeg label={t("theWorld.talk2.backdrop")} value={look.backdrop} options={BACKDROPS.map((one) => ({ value: one, label: t(`theWorld.talk2.backdrop.${one}`) }))} onChange={(backdrop) => setLook((current) => ({ ...current, backdrop }))} />
        </div>
      ) : null}
      <FleetFeedConversation
        className="twk-feed-talk"
        language={language}
        query={query ?? ""}
        onOpenSpeaker={onOpenSpeaker}
        composer={{ nearby: listener, groups, commands, onCommand: runTyped, onSent, onEmptyEnter: deactivateChat }}
      />
    </section>
  );
}
