import { useSyncExternalStore } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { commodoreAvatarKey, mongleBase, objectiveRecordAvatarKey, type AvatarBook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreLiveEvent, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { getT as getCoreT } from "../../../core/client/src/i18n/index.js";
import { answerableMachines, fleetCommodores } from "../../../core/client/src/integration/fleet-read.js";
import { readFleetBook, subscribeFleetBook } from "../../../core/client/src/integration/fleet-machines.js";
import { ownObjectiveRuntime, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getFleetLead, onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { loadAdmiralTranscript, readAdmiralSnapshot, subscribeAdmiral, type AdmiralLiveStream } from "../../admiral/client/admiral-state.js";
import { avatarBookOf, resolveMongleLook } from "../../commodore/client/avatars/avatar-events.js";
import { commodoreLanguage, holdCommodoreTranscripts, loadCommodore, loadTranscript, readCommodore, subscribeCommodoreLive, transcriptNeeded } from "../../commodore/client/commodore-state.js";
import { readGroupClusters, readGroupTimeline, subscribeGroupClusters, subscribeGroupTimelines, watchGroupTimelines } from "../../execution/client/agent/chat/group-timeline-store.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../execution/shared/conversation/types.js";
import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import { collectReservedCommodoreNames, resolveObjectiveCommanderName, resolveObjectiveMemberName, worldCommodoreActorId } from "../../the-world/shared/world-actor-identity.js";
import type { FleetFeedEntry, FleetFeedSpeaker } from "../shared/feed.js";
import { commodoreSpeaker, projectAdmiralEntries, projectCommodoreEntries, projectObjectiveEntries } from "./feed-project.js";

/**
 * 모두의 말을 시각순으로 모으는 한 자리. 보는 화면이 몇이든 한 번만 계산한다.
 *
 * 첫 화면이 열릴 때 모으기를 시작하고 마지막 화면이 닫히고 잠시 뒤 멈춘다. 모으는 동안만 모든 사령관의 기록을 들고 있고
 * (`holdCommodoreTranscripts`), 목표의 대화도 그동안만 이어 둔다. 더 월드의 머리 위 말풍선과 콘솔의 대화 화면이 같은 결과를 읽는다.
 */

/** 사령관마다 말은 이만큼, 도구와 알림은 이만큼까지 싣는다. 도구를 많이 쓰는 한 사람이 다른 사람의 말을 밀어내지 않게 따로 센다. */
const TALK_PER_COMMODORE = 45;
const WORK_PER_COMMODORE = 30;
const PER_OBJECTIVE = 40;
const PER_ADMIRAL = 45;
/** 함께 잇는 목표의 수. 참여자마다 연결이 하나씩 필요해 답을 기다리는 목표와 일하는 목표부터 고른다. */
const MAX_OBJECTIVES = 8;
/** 화면이 잠깐 닫혔다 열리는 사이(상대에게 다녀오기)에 처음부터 다시 모으지 않게 한다. */
const STOP_GRACE_MS = 2_500;
/** 한 머신이 늦어도 모인 말부터 보인다. */
const GATHER_WAIT_MS = 2_500;

const language = (): ConsoleLocale => {
  const known = commodoreLanguage();
  if (known) return known;
  return typeof document !== "undefined" && document.documentElement.lang.startsWith("en") ? "en" : "ko";
};

const NOTHING: readonly never[] = [];

interface Roster {
  readonly commodores: readonly { readonly server: ServerStore; readonly speaker: FleetFeedSpeaker }[];
  readonly names: ReadonlyMap<string, FleetFeedSpeaker>;
  /** 이어 둘 목표마다 그 지휘관. */
  readonly roots: ReadonlyMap<string, FleetFeedSpeaker>;
  readonly byObjective: ReadonlyMap<string, FleetFeedSpeaker>;
}

const needsPerson = (cluster: ObjectiveCluster): boolean => cluster.row?.personTurnAt !== undefined || cluster.row?.glyph === "review"
  || cluster.members.some((member) => !member.pending && (member.awaitingInput === true || member.progress === "awaiting"));

/** 답을 기다리는 목표, 일하는 목표, 나머지 순으로 고르되 선 차례는 바꾸지 않는다. */
function chooseClusters(clusters: readonly ObjectiveCluster[], working: (cluster: ObjectiveCluster) => boolean): readonly ObjectiveCluster[] {
  if (clusters.length <= MAX_OBJECTIVES) return clusters;
  const rank = (cluster: ObjectiveCluster): number => needsPerson(cluster) ? 0 : working(cluster) ? 1 : 2;
  const chosen = new Set(clusters.map((cluster, index) => ({ cluster, index, rank: rank(cluster) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index).slice(0, MAX_OBJECTIVES).map(({ cluster }) => cluster));
  return clusters.filter((cluster) => chosen.has(cluster));
}

function toneOf(key: string, server: ServerStore, fleet: AvatarBook | null): IdentityTone {
  const look = resolveMongleLook(fleet ?? avatarBookOf(server), key);
  return look.tone ?? mongleBase(look.base).tone;
}

const nameOf = (row: ConsoleCommodoreSummary): string => row.alias || row.label || row.commodoreId.slice(0, 8);

function readRoster(locale: ConsoleLocale): Roster {
  const fleet = readFleetBook();
  const names = new Map<string, FleetFeedSpeaker>();
  const commodores = fleetCommodores.get().map(({ server, item }) => {
    const speaker: FleetFeedSpeaker = {
      id: worldCommodoreActorId(item.commodoreId), role: "commodore", name: nameOf(item),
      tone: toneOf(commodoreAvatarKey(item.commodoreId), server, fleet), commodoreId: item.commodoreId,
    };
    names.set(item.commodoreId, speaker);
    return { server, speaker };
  });
  const roots = new Map<string, FleetFeedSpeaker>();
  const byObjective = new Map<string, FleetFeedSpeaker>();
  const reservedNames = collectReservedCommodoreNames([...names.values()].map(({ name }) => name));
  const open = answerableMachines().flatMap((server) => {
    const runtime = ownObjectiveRuntime(server);
    const active = (id: string | undefined): boolean => {
      const session = id === undefined ? undefined : runtime[id];
      return session?.lifecycle === "live" && (session.activity === "running" || session.activity === "background");
    };
    return readGroupClusters(server).filter((cluster) => cluster.root && !cluster.row?.commodore && cluster.row?.glyph !== "done")
      .map((cluster) => ({ server, cluster, working: active(cluster.root) || cluster.members.some((member) => active(member.objectiveId)) }));
  });
  const busy = new Map(open.map(({ cluster, working }) => [cluster, working]));
  const homes = new Map(open.map(({ cluster, server }) => [cluster, server]));
  for (const cluster of chooseClusters(open.map(({ cluster }) => cluster), (one) => busy.get(one) === true)) {
    const server = homes.get(cluster)!;
    const root = cluster.root!;
    const ownerCommodoreName = cluster.commodoreId ? names.get(cluster.commodoreId)?.name : undefined;
    const shared = { rootObjectiveId: root, objectiveTitle: cluster.title, ownerCommodoreName, executionMode: cluster.executionMode, commodoreId: cluster.commodoreId };
    const commander: FleetFeedSpeaker = {
      id: `commander:${root}`, role: "commander", objectiveId: root, ...shared,
      name: resolveObjectiveCommanderName({ title: cluster.title, ownerName: ownerCommodoreName, locale, reservedNames }),
      tone: toneOf(objectiveRecordAvatarKey(root), server, fleet),
    };
    roots.set(root, commander);
    byObjective.set(root, commander);
    cluster.members.filter((member) => !member.pending).forEach((member, index) => {
      byObjective.set(member.objectiveId, {
        id: `member:${member.objectiveId}`, role: "member", objectiveId: member.objectiveId, ...shared,
        name: resolveObjectiveMemberName({ name: member.name, label: member.label, index, locale, reservedNames }),
        tone: toneOf(objectiveRecordAvatarKey(member.objectiveId), server, fleet),
      });
    });
  }
  return { commodores, names, roots, byObjective };
}

/** 말과 일을 따로 세어 최근 것만 남긴다. */
function recent(entries: readonly FleetFeedEntry[]): readonly FleetFeedEntry[] {
  let talk = TALK_PER_COMMODORE;
  let work = WORK_PER_COMMODORE;
  const kept: FleetFeedEntry[] = [];
  for (let index = entries.length - 1; index >= 0 && (talk > 0 || work > 0); index -= 1) {
    const entry = entries[index]!;
    if (entry.channel === "chat" ? talk-- > 0 : work-- > 0) kept.push(entry);
  }
  return kept.reverse();
}

export interface FleetFeedSnapshot {
  readonly entries: readonly FleetFeedEntry[];
  /** 아직 기록을 받는 중이라 빠진 사람이 있을 수 있다. */
  readonly loading: boolean;
  /** 지금 모으는 사람들. 받는 이를 고르는 목록과 얼굴이 쓴다. */
  readonly commodores: readonly FleetFeedSpeaker[];
  readonly crew: readonly FleetFeedSpeaker[];
}

const EMPTY: FleetFeedSnapshot = { entries: NOTHING, loading: true, commodores: NOTHING, crew: NOTHING };

interface CommodoreMemo { readonly speaker: FleetFeedSpeaker; readonly entries: readonly CommodoreTranscriptEntry[]; readonly live: readonly CommodoreLiveEvent[]; readonly names: ReadonlyMap<string, FleetFeedSpeaker>; readonly rows: readonly FleetFeedEntry[] }
interface ObjectiveMemo { readonly speakers: ReadonlyMap<string, FleetFeedSpeaker>; readonly entries: readonly GroupTimelineEntry[]; readonly rows: readonly FleetFeedEntry[] }
interface AdmiralMemo { readonly entries: readonly AdmiralTranscriptEntry[]; readonly live: AdmiralLiveStream; readonly tone: IdentityTone; readonly rows: readonly FleetFeedEntry[] }

/** 같은 값이면 앞의 명부를 그대로 쓴다. 명부가 새것이면 모든 줄을 다시 만들게 된다. */
function sameRoster(a: Roster, b: Roster): boolean {
  const same = (x: FleetFeedSpeaker | undefined, y: FleetFeedSpeaker): boolean => x !== undefined
    && (Object.keys(y) as (keyof FleetFeedSpeaker)[]).every((key) => x[key] === y[key]);
  return a.commodores.length === b.commodores.length && a.roots.size === b.roots.size && a.byObjective.size === b.byObjective.size
    && b.commodores.every(({ server, speaker }, index) => a.commodores[index]!.server === server && same(a.commodores[index]!.speaker, speaker))
    && [...b.byObjective].every(([id, speaker]) => same(a.byObjective.get(id), speaker));
}

function createFleetFeed() {
  const listeners = createListenerSet();
  let watchers = 0;
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  let stop: (() => void) | null = null;
  let dirty = true;
  let rosterDirty = true;
  let timelinesDirty = true;
  let locale: ConsoleLocale = "ko";
  let lead: ServerStore | null = null;
  let roster: Roster = { commodores: NOTHING, names: new Map(), roots: new Map(), byObjective: new Map() };
  let snapshot: FleetFeedSnapshot = EMPTY;
  let startedAt = 0;
  const commodoreMemo = new Map<string, CommodoreMemo>();
  const objectiveMemo = new Map<string, ObjectiveMemo>();
  let admiralMemo: AdmiralMemo | null = null;
  const reading = new Set<string>();
  let releaseTimelines: (() => void) | null = null;
  let watchedRoots = "";

  const changed = (): void => { dirty = true; listeners.emit(); };

  const clear = (): void => {
    commodoreMemo.clear();
    objectiveMemo.clear();
    admiralMemo = null;
    snapshot = EMPTY;
    dirty = rosterDirty = timelinesDirty = true;
  };

  /** 아직 읽지 않은 사령관의 기록을 읽는다. 끊긴 머신은 이어진 뒤에 읽는다. */
  const readMissing = (): void => {
    for (const { server, speaker } of roster.commodores) {
      const id = speaker.commodoreId!;
      if (reading.has(id) || server.connection.status.get() !== "open") continue;
      if (!readCommodore(id, server).view) void loadCommodore(id, false, server);
      const held = readCommodore(id, server);
      // 읽기에 실패한 기록은 그 대화를 열 때 다시 읽는다. 여기서 되풀이하지 않는다.
      if (held.transcriptError !== null || !transcriptNeeded(id, server)) continue;
      reading.add(id);
      void loadTranscript(id, { server }).finally(() => { reading.delete(id); changed(); });
    }
    const admiral = readAdmiralSnapshot();
    if (admiral.installed && !admiral.transcriptLoaded && !reading.has("admiral")) {
      reading.add("admiral");
      void loadAdmiralTranscript().finally(() => { reading.delete("admiral"); changed(); });
    }
  };

  const refreshRoster = (): void => {
    rosterDirty = false;
    const next = readRoster(locale);
    if (!sameRoster(roster, next)) roster = next;
  };

  const followRoster = (): void => {
    if (!stop) return;
    refreshRoster();
    const roots = [...roster.roots.keys()];
    const key = roots.join(",");
    if (key !== watchedRoots) {
      watchedRoots = key;
      const release = releaseTimelines;
      releaseTimelines = watchGroupTimelines(roots);
      release?.();
      timelinesDirty = true;
    }
    readMissing();
  };

  const start = (): void => {
    startedAt = Date.now();
    locale = language();
    const release = holdCommodoreTranscripts();
    const rosterChanged = (): void => { rosterDirty = true; followRoster(); changed(); };
    const settle = setTimeout(changed, GATHER_WAIT_MS);
    const offs = [
      subscribeCommodoreLive(changed),
      fleetCommodores.subscribe(rosterChanged),
      subscribeGroupClusters(rosterChanged),
      subscribeFleetBook(rosterChanged),
      subscribeGroupTimelines(() => { timelinesDirty = true; changed(); }),
      subscribeAdmiral(() => { readMissing(); changed(); }),
      // 일하는 목표가 바뀌면 이어 둘 목표도 바뀐다.
      onEveryMachine((server) => {
        let runtime = ownObjectiveRuntime(server);
        return subscribeServerConsoleState(server, () => {
          const next = ownObjectiveRuntime(server);
          if (next === runtime) return;
          runtime = next;
          rosterChanged();
        });
      }),
    ];
    stop = () => {
      for (const off of offs) off();
      clearTimeout(settle);
      releaseTimelines?.();
      releaseTimelines = null;
      watchedRoots = "";
      release();
      clear();
    };
    followRoster();
  };

  const objectiveRows = (): void => {
    if (!timelinesDirty) return;
    timelinesDirty = false;
    const commander = getCoreT(locale)("cluster.picker.coordinator");
    for (const key of [...objectiveMemo.keys()]) if (!roster.roots.has(key)) objectiveMemo.delete(key);
    for (const [root, speaker] of roster.roots) {
      const { entries } = readGroupTimeline(root, commander);
      const known = objectiveMemo.get(root);
      if (known && known.speakers === roster.byObjective && known.entries === entries) continue;
      objectiveMemo.set(root, { speakers: roster.byObjective, entries, rows: projectObjectiveEntries(roster.byObjective, speaker, entries.slice(-PER_OBJECTIVE), locale) });
    }
  };

  const compute = (): FleetFeedSnapshot => {
    const nextLocale = language();
    const nextLead = getFleetLead();
    if (nextLocale !== locale || nextLead !== lead) {
      locale = nextLocale;
      lead = nextLead;
      clear();
    }
    dirty = false;
    if (rosterDirty) { const before = roster; refreshRoster(); if (before !== roster) timelinesDirty = true; }
    const peerOf = (commodoreId: string, alias: string): ConversationSpeaker => {
      const known = roster.names.get(commodoreId);
      return known ? commodoreSpeaker(known) : { kind: "commodore", commodoreId, name: alias };
    };
    const present = new Set<string>();
    let waiting = false;
    const all: FleetFeedEntry[] = [];
    for (const { server, speaker } of roster.commodores) {
      const id = speaker.commodoreId!;
      present.add(id);
      const held = readCommodore(id, server);
      waiting ||= !held.transcriptLoaded && server.connection.status.get() === "open";
      let memo = commodoreMemo.get(id);
      if (!memo || memo.speaker !== speaker || memo.entries !== held.entries || memo.live !== held.live || memo.names !== roster.names) {
        memo = { speaker, entries: held.entries, live: held.live, names: roster.names, rows: recent(projectCommodoreEntries(speaker, held.entries, held.live, peerOf, locale)) };
        commodoreMemo.set(id, memo);
      }
      all.push(...memo.rows);
    }
    for (const id of [...commodoreMemo.keys()]) if (!present.has(id)) commodoreMemo.delete(id);
    objectiveRows();
    for (const { rows } of objectiveMemo.values()) all.push(...rows);
    const admiral = readAdmiralSnapshot();
    if (admiral.installed) {
      const { tone } = admiral.style;
      if (!admiralMemo || admiralMemo.entries !== admiral.transcript || admiralMemo.live !== admiral.live || admiralMemo.tone !== tone) {
        // 입안에서 오간 말은 갑판이 사령관의 말까지 함께 보인다. 여기서는 제독과 사람의 말만 남아 앞뒤가 끊긴다.
        const entries = admiral.transcript.filter((entry) => !("planId" in entry && entry.planId)).slice(-PER_ADMIRAL);
        admiralMemo = { entries: admiral.transcript, live: admiral.live, tone, rows: projectAdmiralEntries(entries, admiral.live, tone, locale) };
      }
      all.push(...admiralMemo.rows);
      waiting ||= !admiral.transcriptLoaded;
    } else admiralMemo = null;
    all.sort((a, b) => a.at - b.at);
    const same = all.length === snapshot.entries.length && all.every((entry, index) => entry === snapshot.entries[index]);
    const entries = same ? snapshot.entries : all;
    const loading = waiting && Date.now() - startedAt < GATHER_WAIT_MS;
    const commodores = memoCommodores(roster);
    const crew = memoCrew(roster);
    return entries === snapshot.entries && loading === snapshot.loading && commodores === snapshot.commodores && crew === snapshot.crew
      ? snapshot : { entries, loading, commodores, crew };
  };

  return {
    subscribe(listener: () => void): () => void {
      const off = listeners.subscribe(listener);
      watchers += 1;
      if (stopTimer !== null) { clearTimeout(stopTimer); stopTimer = null; }
      if (!stop) start();
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        off();
        watchers -= 1;
        if (watchers > 0) return;
        stopTimer = setTimeout(() => { stopTimer = null; stop?.(); stop = null; }, STOP_GRACE_MS);
      };
    },
    /** 아무도 보지 않으면 모으지 않는다. */
    read(): FleetFeedSnapshot {
      if (dirty && stop) snapshot = compute();
      return snapshot;
    },
  };
}

const commodoreLists = new WeakMap<Roster, readonly FleetFeedSpeaker[]>();
function memoCommodores(roster: Roster): readonly FleetFeedSpeaker[] {
  let list = commodoreLists.get(roster);
  if (!list) commodoreLists.set(roster, list = roster.commodores.map(({ speaker }) => speaker));
  return list;
}
const crewLists = new WeakMap<Roster, readonly FleetFeedSpeaker[]>();
function memoCrew(roster: Roster): readonly FleetFeedSpeaker[] {
  let list = crewLists.get(roster);
  if (!list) crewLists.set(roster, list = [...roster.byObjective.values()]);
  return list;
}

const feed = createFleetFeed();

export const subscribeFleetFeed = feed.subscribe;
export const readFleetFeed = feed.read;

/** 보는 동안만 모은다. 여러 화면이 함께 불러도 한 번만 계산한다. */
export const useFleetFeed = (): FleetFeedSnapshot => useSyncExternalStore(feed.subscribe, feed.read, feed.read);
