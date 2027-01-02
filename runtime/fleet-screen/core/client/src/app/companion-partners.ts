import { useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";

import { commodoreReads } from "../../../../features/commodore/client/commodore-reads.js";
import { hasCommodoreComposerDraft } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { commodoreRevision, openAsks, subscribeCommodore } from "../../../../features/commodore/client/commodore-state.js";
import { computeTaskforceUnreadCount } from "../../../../features/commodore/client/taskforce/display-model.js";
import { readTaskforceCursor, subscribeTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { livePersonHolds } from "../../../../features/objectives/client/board-commodore.js";
import { fleetCommodores, fleetObjectives, fleetTaskforces } from "../integration/fleet-read.js";
import { fleetFeedName } from "../../../../features/fleet-feed/client/identity.js";
import { useFleetFeedGlance, useFleetFeedUnread } from "../../../../features/fleet-feed/client/feed-reads.js";
import { FLEET_FEED_SURFACE_ID } from "../../../../features/fleet-feed/client/nav.js";
import { getFleetMachines, onEveryMachine, useFleetLead } from "../runtime/fleet.js";
import type { ServerStore } from "../runtime/server-store.js";

/** 제독 대화창에서 고를 수 있는 사령관이나 태스크포스 하나. 함대의 모든 머신에서 모은다. */
export interface CompanionPartner {
  readonly id: string;
  /** 이 상대가 사는 머신. */
  readonly server: ServerStore;
  readonly name: string;
  /** 태스크포스에 있는 사령관들. 사령관 한 명이면 비운다. */
  readonly members?: readonly string[];
  /** 모두의 말이 모이는 대화. 사람을 부르거나 답을 기다리는 상대가 아니다. */
  readonly fleetFeed?: true;
  readonly state: "ask" | "new" | "running" | "idle";
  /** 마지막 말. 목록에서 무슨 대화였는지 알아보게 한다. */
  readonly last: string;
  readonly lastAt: number;
  /** 답을 기다리기 시작한 때. 오래 기다린 사람이 먼저 선다. */
  readonly waitingSince: number;
}

/** 답을 기다리는 사람, 새 답을 남긴 사람, 나머지는 최근에 말한 순서. */
export function orderPartners(partners: readonly CompanionPartner[]): readonly CompanionPartner[] {
  const rank = { ask: 0, new: 1, running: 2, idle: 2 } as const;
  return [...partners].sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === "ask" && b.state === "ask" ? a.waitingSince - b.waitingSince : b.lastAt - a.lastAt));
}

export function useCompanionPartners(): readonly CompanionPartner[] {
  const rows = fleetCommodores.use();
  const revision = useSyncExternalStore(subscribeCommodore, commodoreRevision, commodoreRevision);
  const objectives = fleetObjectives.use();
  const counts = useSyncExternalStore(subscribeUnread, unreadCommodores, unreadCommodores);
  const handed = useMemo(() => new Set(objectives.filter(({ item }) => livePersonHolds(item).length > 0).map(({ item }) => item.commodoreId)), [objectives]);
  const commodores = useMemo(() => rows.map(({ server, item: row }): CompanionPartner => {
    const id = row.commodoreId;
    const asks = openAsks(id, server);
    return {
      id,
      server,
      name: row.alias || row.label || id.slice(0, 8),
      state: asks.length > 0 || handed.has(id) ? "ask" : row.run?.phase === "turn" ? "running" : counts.split(",").includes(id) ? "new" : "idle",
      last: row.last ? previewPlainText(row.last.text) : "",
      lastAt: row.last?.at ?? 0,
      waitingSince: asks[0]?.at ?? row.last?.at ?? 0,
    };
    // `revision`이 질문의 변화를 알린다.
  }), [handed, revision, rows, counts]);
  const rooms = fleetTaskforces.use();
  // 읽은 자리는 요약과 따로 바뀐다.
  const unread = useSyncExternalStore(subscribeTaskforces, unreadTaskforces, unreadTaskforces);
  return useMemo(() => {
    const names = new Map(commodores.map(({ id, name }) => [id, name]));
    return [...commodores, ...rooms.map(({ server, item: room }): CompanionPartner => {
      const { preview } = room;
      const speaker = preview?.speaker.kind === "commodore" ? names.get(preview.speaker.commodoreId) : undefined;
      const lastAt = preview?.at ?? room.createdAt;
      return {
        id: room.id,
        server,
        name: room.name,
        members: room.members,
        // 멈춘 논의는 사람이 이어 주기를 기다린다.
        state: room.chainPaused ? "ask" : room.judging.length > 0 ? "running" : unread.split(",").includes(room.id) ? "new" : "idle",
        last: preview ? `${speaker ? `${speaker}: ` : ""}${previewPlainText(preview.text)}` : "",
        lastAt,
        waitingSince: lastAt,
      };
    })];
  }, [commodores, rooms, unread]);
}

/** 전체 채팅. 마지막 말과 새 말은 기록을 모으지 않고 사령관 목록의 요약으로 안다. */
export function useFleetFeedPartner(language: string): CompanionPartner | null {
  const lead = useFleetLead();
  const rows = fleetCommodores.use();
  const glance = useFleetFeedGlance();
  const fresh = useFleetFeedUnread();
  return useMemo(() => lead && rows.length > 0 ? {
    id: FLEET_FEED_SURFACE_ID, server: lead, name: fleetFeedName(language), members: rows.map(({ item }) => item.commodoreId), fleetFeed: true,
    state: fresh ? "new" : "idle", last: glance ? `${glance.name}: ${glance.text}` : "", lastAt: glance?.at ?? 0, waitingSince: 0,
  } : null, [fresh, glance, language, lead, rows]);
}

/** 읽지 않은 답이 있는 태스크포스들. 바뀌었는지 견줄 수 있게 한 줄로 잇는다. */
export function unreadTaskforces(): string {
  return fleetTaskforces.get()
    .filter(({ server, item }) => computeTaskforceUnreadCount({ lastSeq: item.lastSeq, counts: item.counts }, readTaskforceCursor(item.id, server)) > 0)
    .map(({ item }) => item.id)
    .join(",");
}

const subscribeUnread = (listener: () => void): (() => void) => onEveryMachine((server) => commodoreReads.of(server).subscribe(listener));
/** 읽지 않은 답이 있는 사령관들. */
const unreadCommodores = (): string => getFleetMachines().flatMap((server) => [...commodoreReads.of(server).snapshot().keys()]).join(",");

/** 목록을 펼친 순간 쓰던 글이 남아 있는 상대들. */
export function partnersWithDrafts(partners: readonly CompanionPartner[]): ReadonlySet<string> {
  return new Set(partners.filter(({ id, server }) => hasCommodoreComposerDraft(id, server)).map(({ id }) => id));
}

const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const SYLLABLES = 0xac00;
const isSyllable = (char: string): boolean => char >= "가" && char <= "힣";
const initialOf = (char: string): string => isSyllable(char) ? INITIALS[Math.floor((char.charCodeAt(0) - SYLLABLES) / 588)]! : char;
/** 받침을 뺀 글자. '한'을 치려고 '하'까지 친 동안에도 이름이 사라지지 않게 한다. */
const openOf = (char: string): string => isSyllable(char) ? String.fromCharCode(char.charCodeAt(0) - (char.charCodeAt(0) - SYLLABLES) % 28) : char;

/** 이름이나 마지막 말의 일부나 첫소리(ㅎㄱ)로 찾는다. 마지막 글자는 조합하는 중일 수 있어 너그럽게 견준다. */
export function matchesPartnerText(text: string, query: string): boolean {
  const target = [...text.toLowerCase().replace(/\s/gu, "")];
  const wanted = [...query.toLowerCase().replace(/\s/gu, "")];
  if (wanted.length === 0) return true;
  return target.some((_, start) => wanted.every((char, index) => {
    const other = target[start + index];
    if (other === undefined) return false;
    if (char === other || INITIALS.includes(char) && char === initialOf(other)) return true;
    return index === wanted.length - 1 && isSyllable(char) && openOf(char) === char && openOf(other) === char;
  }));
}

/** 한글을 조합하는 도중에 입력칸을 바꾸면 마지막 글자가 새 상대에게 흘러간다. 조합이 끝난 뒤에 일을 치른다. */
export function useAfterComposition(host: HTMLElement | null): (run: () => void) => void {
  const gate = useMemo(() => {
    let active = false;
    let pending: (() => void) | null = null;
    return {
      start: () => { active = true; },
      end: () => {
        active = false;
        // 이어지는 조합은 끝난 바로 다음에 시작한다.
        setTimeout(() => {
          if (active || !pending) return;
          const run = pending;
          pending = null;
          run();
        });
      },
      after: (run: () => void) => {
        if (!active) { run(); return; }
        pending = run;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      },
    };
  }, []);
  useEffect(() => {
    if (!host) return undefined;
    host.addEventListener("compositionstart", gate.start, true);
    host.addEventListener("compositionend", gate.end, true);
    return () => {
      host.removeEventListener("compositionstart", gate.start, true);
      host.removeEventListener("compositionend", gate.end, true);
    };
  }, [gate, host]);
  return gate.after;
}

/** 목록에서 고른 Enter가 떼어지기 전에 새 상대의 입력칸으로 흘러가 쓰던 글을 보내지 않게 한다. */
export function useHeldEnter(): { readonly hold: (byKey: boolean) => void; readonly onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void } {
  const held = useRef(false);
  useEffect(() => {
    const release = (event: globalThis.KeyboardEvent): void => { if (event.key === "Enter") held.current = false; };
    window.addEventListener("keyup", release, true);
    return () => window.removeEventListener("keyup", release, true);
  }, []);
  return useMemo(() => ({
    hold: (byKey: boolean): void => { held.current = byKey; },
    onKeyDownCapture: (event: KeyboardEvent<HTMLElement>): void => {
      if (event.key !== "Enter" || !(held.current && event.repeat)) return;
      event.preventDefault();
      event.stopPropagation();
    },
  }), []);
}
