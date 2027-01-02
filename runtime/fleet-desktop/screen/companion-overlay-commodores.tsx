import { ADMIRAL_TALK_AWAY, readAdmiralTalk, type AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { sanitizeAvatarFuzz, type CompanionAppearanceInvalidationKind } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { admiralChipsBeside, type CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { isMachineConnectionOf } from "@fleet-console/protocol/remote/machines";
import {
  computeSafeRoamBounds,
  createCommodoreFeeds,
  hasClearKeepOutPosition,
  mountCompanionOverlay,
  mountCompanionRoom,
  type CompanionBehaviorPreferences,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionKeepOutRect,
  type CompanionOverlayMountHandle,
  type CompanionSavedPosition,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";

import { companionRoomId, type CompanionCommodoreRef, type CompanionOutCommodore } from "../bridge/companion.js";
import type { CompanionChatTargetChangedPayload, CompanionOverlayBootstrapData, CompanionOverlayBridgeApi, CompanionStateChangedPayload } from "./companion-overlay.js";

/** 사령관마다 다르지 않은 무대의 상태. */
interface CrewState {
  readonly workArea: CompanionWorkArea;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly paused: boolean;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly motion?: ConsoleMotionLevel | undefined;
  readonly batteryStillActive: boolean;
}

interface ActorHit {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly bound?: { readonly x: number; readonly y: number } | undefined;
}

interface Member {
  readonly ref: CompanionCommodoreRef;
  readonly host: HTMLElement;
  readonly mount: Pick<CompanionOverlayMountHandle, "update" | "invalidateAppearance" | "syncExternalPointer" | "getStandingPoint" | "getChipHeight" | "unmount">;
  out: CompanionOutCommodore;
  hit: ActorHit | null;
}

const keyOf = ({ connectionId, commodoreId }: CompanionCommodoreRef): string => `${connectionId}/${commodoreId}`;
const SETTINGS_PATH = "/api/v1/settings/global";
const OBSTACLE_GAP_PX = 8;

/**
 * 바탕화면에 꺼낸 사령관과 단체방들. 사령관은 제독과 같은 무대를 하나씩 세우고, 단체방은 겹친 얼굴로 세운다. 빈자리의 클릭은 받지 않는다.
 * 언제 나오고 들어가는지, 퀵 입력이 누구의 것인지는 메인 프로세스가 정한다.
 */
export function createCommodoreCrew({ host, bridge, transport, bootstrap, theme, locale, motion, onMotionChange, setPassthrough, onActorHitChange, admiralSpot }: {
  readonly host: HTMLElement;
  readonly bridge: CompanionOverlayBridgeApi["companion"];
  readonly transport: CompanionHostTransport;
  readonly bootstrap: CompanionOverlayBootstrapData;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly motion: ConsoleMotionLevel;
  readonly onMotionChange?: ((motion: ConsoleMotionLevel) => void) | undefined;
  readonly setPassthrough: (who: string, passthrough: boolean) => void;
  readonly onActorHitChange: (who: string, hit: ActorHit | null) => void;
  readonly admiralSpot: () => { readonly x: number; readonly y: number; readonly size: number; readonly chip: number } | null;
}) {
  const feeds = createCommodoreFeeds(transport, (id) => connections.find((connection) => connection.id === id)?.fleetId
    ?? connections.find((connection) => isMachineConnectionOf(id, connection.id))?.id ?? id,
  (leadId) => connections.filter(({ id, fleetId }) => id !== leadId && fleetId === leadId).map(({ id }) => id));
  const members = new Map<string, Member>();
  let shared: CrewState = {
    workArea: bootstrap.workArea,
    displays: bootstrap.displays,
    paused: bootstrap.paused === true,
    theme,
    locale,
    behaviorPreferences: bootstrap.preferences,
    motion,
    batteryStillActive: bootstrap.batteryStillActive === true,
  };
  let connections: readonly CompanionConnectionDescriptor[] = bootstrap.connections ?? [];
  let homeConnectionId = bootstrap.homeConnectionId;
  let chatBehind = false;
  let target: CompanionChatTargetChangedPayload | null = null;
  let avatarFuzz: number | undefined;
  let desk = bootstrap.desk ?? null;
  let consoleObstacle: CompanionBounds | null = bootstrap.consoleObstacle ?? null;
  let disposed = false;

  /** 솜결은 이 기기의 표시 설정이라 제독처럼 늘 집 서버에서 읽는다. */
  const readFuzz = async (): Promise<void> => {
    if (homeConnectionId === null || members.size === 0) return;
    try {
      const response = await transport.request(homeConnectionId, SETTINGS_PATH, { method: "GET", headers: { Accept: "application/json" } });
      if (!response.ok) return;
      const next = sanitizeAvatarFuzz((await response.json() as { readonly avatarFuzz?: unknown } | null)?.avatarFuzz);
      if (disposed || next === null || next === undefined) return;
      avatarFuzz = next;
      for (const { mount } of members.values()) mount.update({ avatarFuzz });
    } catch {
      // 읽지 못하면 기본 솜결로 그린다.
    }
  };

  const talkOf = (key: string): {
    readonly talk: AdmiralTalk;
    readonly destination: AdmiralTalk["form"];
    readonly quickBounds: CompanionBounds | null;
    readonly quickOccupied: CompanionBounds | null;
    readonly folding: boolean;
  } => {
    if (target?.commodore && keyOf(target.commodore) === key) {
      const talk = readAdmiralTalk(target.quickTalk ?? target.talk);
      return {
        // 아직 그려지지 않은 퀵 입력은 접힌 것과 같다.
        talk: chatBehind ? { ...talk, form: "away" } : talk,
        destination: talk.form,
        quickBounds: target.quickBounds ?? null,
        quickOccupied: target.quickOccupied ?? null,
        folding: target.folding === true,
      };
    }
    const words = target?.commodoreWords?.find((item) => keyOf(item) === key)?.words ?? null;
    return { talk: { ...ADMIRAL_TALK_AWAY, words }, destination: "away", quickBounds: null, quickOccupied: null, folding: false };
  };

  const isOffline = ({ connectionId }: CompanionCommodoreRef): boolean =>
    connections.length > 0 && !connections.some(({ id }) => connectionId === id || isMachineConnectionOf(connectionId, id));

  /** 같은 모니터의 콘솔 창과, 왼쪽과 가운데에 펴 둔 칸. 겹친 캐릭터만 비켜 서고, 빈자리가 없으면 임시로 숨긴다. */
  const obstacles = (): readonly CompanionBounds[] => [
    ...(consoleObstacle ? [consoleObstacle] : []),
    ...(desk?.left !== undefined ? [{ x: 0, y: 0, width: desk.left, height: shared.workArea.height }] : []),
    ...(desk?.center ? [desk.center] : []),
  ];
  const obstacleZones = (): readonly CompanionKeepOutRect[] =>
    obstacles().map((rect) => ({
      left: rect.x - OBSTACLE_GAP_PX,
      top: rect.y - OBSTACLE_GAP_PX,
      right: rect.x + rect.width + OBSTACLE_GAP_PX,
      bottom: rect.y + rect.height + OBSTACLE_GAP_PX,
      firm: true,
    }));
  const avoidKeyOf = (): string =>
    obstacles().map(({ x, y, width, height }) => `${x},${y},${width},${height}`).join(";");
  const isCovered = (from: { readonly x: number; readonly y: number }): boolean => {
    const zones = obstacleZones();
    return zones.length > 0 && !hasClearKeepOutPosition(computeSafeRoamBounds(shared.workArea.width, shared.workArea.height, shared.behaviorPreferences?.actorSize), zones, from);
  };
  const isCommodoreCovered = (out: CompanionOutCommodore, standing: { readonly x: number; readonly y: number } | null): boolean =>
    isCovered(standing ?? { x: out.position.xRatio * shared.workArea.width, y: out.position.yRatio * shared.workArea.height });
  /** 이 사람의 일이 가운데 대화 옆에 펼쳐져 있다. 제독이 물으면 `null`이다. */
  const showsWork = (key: string | null): boolean => desk?.work !== undefined && (desk.work.commodore ? keyOf(desk.work.commodore) : null) === key;
  /** 이 사람이 연 플로우가 가운데 칸에 펼쳐져 있다. 제독이 물으면 `null`이다. */
  const showsFlow = (key: string | null): boolean =>
    desk?.view === "flow" && (desk.flow?.commodore ? keyOf(desk.flow.commodore) : null) === key;
  /** 제독·사령관·태스크포스가 함께 쓰는 곁 칩·발밑 칩 상태. */
  const chipStateOf = (key: string | null) => ({
    workOpen: showsWork(key),
    leftPanel: desk?.left ?? 0,
    openChips: { list: desk?.left !== undefined, flow: showsFlow(key) },
  });

  const present = (member: Member): void => {
    const key = keyOf(member.ref);
    const { talk, destination, ...quick } = talkOf(key);
    // 몸이 그려진 뒤에야 사이드바의 자리에 세울 수 있다. 그전에는 바탕화면의 자리가 비치지 않게 숨긴다.
    const flight = member.hit ? member.out.flight ?? null : null;
    const currentObstacles = obstacles();
    const isRoom = companionRoomId(member.ref.commodoreId) !== null;
    if (isRoom) {
      member.mount.update({
        ...chipStateOf(key),
        obstacles: currentObstacles,
        initialPosition: member.out.position,
        flight,
        offline: isOffline(member.ref),
        unread: member.out.unread === true,
      } as Parameters<typeof member.mount.update>[0]);
    } else {
      const covered = isCommodoreCovered(member.out, member.mount.getStandingPoint());
      member.mount.update({
        ...chipStateOf(key),
        avoidKey: avoidKeyOf(),
        onDeck: covered && !flight,
        initialPosition: member.out.position,
        talk,
        destination: flight ? "chat" : destination,
        ...quick,
        flight,
        offline: isOffline(member.ref),
        unread: member.out.unread === true,
      });
    }
    const hides = member.out.flight?.way === "out" && !member.hit;
    if (hides) member.host.style.opacity = "0";
    else if (member.host.style.opacity !== "") {
      // 무대가 첫 자리를 감춘 그림을 올린 뒤에 드러낸다.
      requestAnimationFrame(() => requestAnimationFrame(() => { member.host.style.opacity = ""; }));
    }
  };

  /** 저를 뺀 제독과 사령관이 선 자리. 발밑의 칩과 제독 옆의 칩까지 비워 두어 서로의 칩을 가리지 않는다. 제독이 물으면 `null`이다. */
  const othersOf = (key: string | null) => {
    const admiral = admiralSpot();
    const beside = admiral ? admiralChipsBeside(admiral.size / 2) : 0;
    const own = (key === null ? admiral?.chip : members.get(key)?.mount.getChipHeight()) ?? 0;
    const box = (x: number, y: number, r: number, chip: number, side: number) => ({ left: x - r - side, right: x + r + side, top: y - r - own, bottom: y + r + chip });
    return [
      ...(admiral && key !== null ? [box(admiral.x, admiral.y, admiral.size / 2, admiral.chip, beside)] : []),
      ...[...members].flatMap(([id, { hit, mount }]) => {
        if (id === key || !hit) return [];
        const { x, y } = mount.getStandingPoint() ?? { x: hit.hitX, y: hit.hitY };
        return [box(x, y, hit.hitRadius, mount.getChipHeight(), key === null ? beside : admiralChipsBeside(hit.hitRadius))];
      }),
    ];
  };

  const add = (out: CompanionOutCommodore): void => {
    const ref: CompanionCommodoreRef = { connectionId: out.connectionId, commodoreId: out.commodoreId };
    const key = keyOf(ref);
    const element = document.createElement("div");
    element.className = "companion-overlay-commodore";
    element.dataset.commodoreId = ref.commodoreId;
    if (out.flight?.way === "out") element.style.opacity = "0";
    host.append(element);
    const { talk, destination } = talkOf(key);
    const sendBack = (): void => { void bridge.setCommodoreOut?.({ ...ref, out: false }).catch(() => {}); };
    const onHit = (hit: ActorHit | null): void => {
      const member = members.get(key);
      if (!member) return;
      const first = member.hit === null && hit !== null;
      member.hit = hit;
      onActorHitChange(key, hit);
      if (first && member.out.flight) present(member);
    };
    const callbacks = {
      onPointerPassthroughChange: (passthrough: boolean) => setPassthrough(key, passthrough),
      isPointerPressed: bridge.pointerPressed && (async () => (await bridge.pointerPressed!()).pressed),
      onPositionChange: (position: CompanionSavedPosition) => { void bridge.savePosition?.({ ...position, commodore: ref }).catch(() => {}); },
      onSeatFlight: (step: { readonly seq: number; readonly phase: "drawn" | "landed" }) => { void bridge.avatarFlight?.({ ...step, commodore: ref }).catch(() => {}); },
    };
    const taskforceId = companionRoomId(ref.commodoreId);
    const onDeskChip = (id: "list" | "flow" | "console", anchor: { readonly x: number; readonly y: number; readonly actorSize?: number | undefined }): void => {
      if (id === "list") void bridge.toggleDesk?.({ part: "left" }).catch(() => {});
      else void bridge.talk({ event: { type: id }, ...ref, anchor }).catch(() => {});
    };
    const onSidePanel = bridge.toggleDesk && (() => { void bridge.toggleDesk!({ part: "work", commodore: ref }).catch(() => {}); });
    if (taskforceId !== null) {
      const mount = mountCompanionRoom(element, {
        ...shared,
        ...chipStateOf(key),
        obstacles: obstacles(),
        initialPosition: out.position,
        offline: isOffline(ref),
        unread: out.unread === true,
        ...(avatarFuzz !== undefined ? { avatarFuzz } : {}),
      }, {
        feeds,
        connectionId: ref.connectionId,
        taskforceId,
        onReturn: sendBack,
        onGone: sendBack,
        onHitChange: onHit,
        callbacks: {
          ...callbacks,
          onTalk: (event, anchor) => { void bridge.talk({ event, ...ref, anchor }).catch(() => {}); },
          onChip: onDeskChip,
          onSidePanel,
        },
      });
      members.set(key, { ref, host: element, mount, out, hit: null });
      return;
    }
    const covered = isCommodoreCovered(out, null);
    const mount = mountCompanionOverlay(element, {
      homeConnectionId,
      connections,
      ...shared,
      ...chipStateOf(key),
      visible: true,
      onDeck: covered && !out.flight,
      talk,
      destination,
      avoidKey: avoidKeyOf(),
      initialPosition: out.position,
      pointerTarget: "actor",
      offline: isOffline(ref),
      ...(avatarFuzz !== undefined ? { avatarFuzz } : {}),
    }, {
      transport,
      commodore: {
        ...ref,
        feeds,
        onReturn: sendBack,
        onGone: sendBack,
      },
      roamConfig: { keepOut: () => [...othersOf(key), ...obstacleZones()], keepOutWalksOnly: true, glideFromFirm: true },
      onActorHitChange: onHit,
      callbacks: {
        ...callbacks,
        onTalk: (event, { anchor }) => { void bridge.talk({ event, ...ref, anchor }).catch(() => {}); },
        onChip: (id, { anchor }) => onDeskChip(id, anchor),
        onSidePanel,
        onOpenLink: bridge.openLink && ((url) => { void bridge.openLink!({ url }).catch(() => {}); }),
        onWordsShown: () => { void bridge.wordsShown?.().catch(() => {}); },
        onPreferencesChange: bridge.setPreferences && ((patch) => { void bridge.setPreferences!(patch).catch(() => {}); }),
        onMotionChange,
        onSelectDisplay: bridge.selectDisplay && ((displayId) => { void bridge.selectDisplay!({ displayId }).catch(() => {}); }),
      },
    });
    members.set(key, { ref, host: element, mount, out, hit: null });
  };

  const remove = (key: string, { host: element, mount }: Member): void => {
    members.delete(key);
    setPassthrough(key, true);
    onActorHitChange(key, null);
    mount.unmount();
    element.remove();
  };

  const follow = (next: readonly CompanionOutCommodore[]): void => {
    const wanted = new Map(next.map((out) => [keyOf(out), out]));
    for (const [key, member] of [...members]) if (!wanted.has(key)) remove(key, member);
    const had = members.size;
    for (const [key, out] of wanted) {
      const member = members.get(key);
      if (!member) add(out);
      else {
        member.out = out;
        present(member);
      }
    }
    if (had === 0 && members.size > 0 && avatarFuzz === undefined) void readFuzz();
  };
  follow(bootstrap.commodores ?? []);

  return {
    /** 제독이 산책하며 비켜 갈 자리. */
    spots: () => [...othersOf(null), ...obstacleZones()],
    /** 제독이 보는 두 칸. 설 자리가 남지 않으면 물러났다가 칸이 접히면 돌아온다. */
    admiralDesk: (standing: { readonly x: number; readonly y: number } | null) => ({
      ...chipStateOf(null),
      avoidKey: avoidKeyOf(),
      covered: standing !== null && isCovered(standing),
    }),
    followState(payload: CompanionStateChangedPayload, behind: boolean): void {
      chatBehind = behind;
      homeConnectionId = payload.homeConnectionId;
      if (payload.connections) connections = payload.connections;
      if (typeof payload.paused === "boolean" && payload.paused !== shared.paused) this.update({ paused: payload.paused });
      if (payload.preferences) this.update({ behaviorPreferences: payload.preferences, batteryStillActive: payload.batteryStillActive === true });
      desk = payload.desk ?? null;
      consoleObstacle = payload.consoleObstacle ?? null;
      follow(payload.commodores ?? []);
    },
    followTalk(payload: CompanionChatTargetChangedPayload): void {
      target = payload;
      for (const member of members.values()) present(member);
    },
    update(patch: Partial<CrewState>): void {
      shared = { ...shared, ...patch };
      for (const member of members.values()) {
        member.mount.update(patch);
        if (patch.workArea || patch.behaviorPreferences) present(member);
      }
    },
    invalidateAppearance(kind: CompanionAppearanceInvalidationKind, connectionId?: string): void {
      if (kind === "avatarFuzz") void readFuzz();
      else feeds.refreshAvatars(connectionId);
    },
    syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void {
      for (const { mount } of members.values()) mount.syncExternalPointer(pointer);
    },
    dispose(): void {
      disposed = true;
      for (const [key, member] of [...members]) remove(key, member);
    },
  };
}
