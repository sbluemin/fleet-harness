import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { ADMIRAL_TALK_AWAY, stepAdmiralTalk, type AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionBehaviorPreferences,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionSavedPosition,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";

import type {
  CompanionChatTargetChangedPayload,
  CompanionDisplayChangedPayload,
  CompanionOverlayBridgeApi,
  CompanionPointerChangedPayload,
} from "../companion-overlay";
import { HARNESS_COMMODORE, HARNESS_HOME_CONNECTION_ID } from "./transport";

export interface HarnessBridgeSnapshot {
  readonly talks: readonly Parameters<CompanionOverlayBridgeApi["companion"]["talk"]>[0][];
  readonly talk: AdmiralTalk;
  /** 말풍선에서 누른 웹 링크. */
  readonly links: readonly string[];
  readonly pointerPassthrough: boolean;
  readonly position: CompanionSavedPosition | null;
  readonly preferences: CompanionBehaviorPreferences;
  readonly powerPaused: boolean;
  readonly snoozed: boolean;
}

export interface HarnessBridgeController {
  readonly bridge: CompanionOverlayBridgeApi;
  readonly emitPointerChanged: (payload: CompanionPointerChangedPayload) => void;
  summon(): void;
  resetPosition(): void;
  closeChat(): void;
  emitDisplayChanged(workArea: CompanionWorkArea): void;
  emitPowerPaused(paused: boolean): void;
  emitThemeChanged(theme: "dark" | "light"): void;
  emitLocaleChanged(locale: string): void;
  getSnapshot(): HarnessBridgeSnapshot;
  subscribeSnapshot(listener: (snapshot: HarnessBridgeSnapshot) => void): () => void;
}

function createTopic<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    subscribe(listener: (payload: T) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(payload: T): void {
      for (const listener of [...listeners]) listener(payload);
    },
  };
}

export function createHarnessBridge(options: {
  readonly workArea: CompanionWorkArea;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly position?: CompanionSavedPosition | undefined;
  /** 사령관 하나를 꺼내 둔다. */
  readonly commodoreOut?: boolean | undefined;
}): HarnessBridgeController {
  const displayChanged = createTopic<CompanionDisplayChangedPayload>();
  const chatTargetChanged = createTopic<CompanionChatTargetChangedPayload>();
  const themeChanged = createTopic<{ readonly theme: "dark" | "light" } | "dark" | "light">();
  const localeChanged = createTopic<{ readonly locale: string } | string>();
  const pointerChanged = createTopic<CompanionPointerChangedPayload>();
  const summonRequested = createTopic<{ readonly openMode?: "plan" } | undefined>();
  const positionReset = createTopic<void>();
  const preferencesChanged = createTopic<{ readonly preferences: CompanionBehaviorPreferences }>();
  const motionChanged = createTopic<{ readonly motion: ConsoleMotionLevel }>();
  const powerPaused = createTopic<{ readonly paused: boolean }>();
  const snapshotChanged = createTopic<HarnessBridgeSnapshot>();

  let workArea = options.workArea;
  let displays: readonly CompanionDisplayDescriptor[] = [
    { id: 1, label: "Display 1 (Primary)", active: true },
    { id: 2, label: "Display 2 (External)", active: false },
  ];
  let snapshot: HarnessBridgeSnapshot = {
    talks: [],
    talk: ADMIRAL_TALK_AWAY,
    links: [],
    pointerPassthrough: true,
    position: null,
    preferences: DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
    powerPaused: false,
    snoozed: false,
  };
  const update = (patch: Partial<HarnessBridgeSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    snapshotChanged.emit(snapshot);
  };
  const commodore = { connectionId: HARNESS_HOME_CONNECTION_ID, commodoreId: HARNESS_COMMODORE.id };
  let commodoreTalk = ADMIRAL_TALK_AWAY;
  const emitTalk = (): void => chatTargetChanged.emit({
    talk: snapshot.talk,
    ...(commodoreTalk.words ? { commodoreWords: [{ ...commodore, words: commodoreTalk.words }] } : {}),
  });
  const resetPosition = (): void => {
    update({ position: null });
    positionReset.emit();
  };

  return {
    bridge: {
      bootstrap: {
        document: "companion-overlay",
        platform: "darwin",
        locale: options.locale,
        theme: options.theme,
        enabled: true,
        mainWindowVisible: false,
        homeConnectionId: HARNESS_HOME_CONNECTION_ID,
        connections: options.connections,
        displays,
        workArea,
        chatOpen: false,
        overlayVisible: true,
        ...(options.position ? { position: options.position } : {}),
        preferences: snapshot.preferences,
        ...(options.commodoreOut ? { commodores: [{ ...commodore, position: { xRatio: 0.08, yRatio: 0.88 } }] } : {}),
      },
      companion: {
        async setPointerPassthrough({ passthrough }) {
          if (snapshot.pointerPassthrough !== passthrough) update({ pointerPassthrough: passthrough });
        },
        async talk(input) {
          if (input.commodoreId) {
            const next = stepAdmiralTalk(commodoreTalk, input.event);
            // 사령관의 퀵 입력은 여기에 없다. 누르면 말만 거둔다.
            commodoreTalk = next.form === "away" ? next : ADMIRAL_TALK_AWAY;
            update({ talks: [...snapshot.talks, input] });
          } else update({ talks: [...snapshot.talks, input], talk: stepAdmiralTalk(snapshot.talk, input.event) });
          emitTalk();
        },
        async openLink({ url }) {
          update({ links: [...snapshot.links, url] });
        },
        async savePosition(position) {
          update({ position });
        },
        async setSnoozed({ snoozed }) {
          update({ snoozed });
        },
        async resetPosition() {
          resetPosition();
        },
        async setPreferences(patch) {
          update({ preferences: { ...snapshot.preferences, ...patch } });
          preferencesChanged.emit({ preferences: snapshot.preferences });
        },
        async setMotion({ motion }) {
          motionChanged.emit({ motion });
        },
        async selectDisplay({ displayId }) {
          displays = displays.map((display) => ({ ...display, active: display.id === displayId }));
          displayChanged.emit({ workArea, displays });
        },
      },
      on: {
        companionSummonRequested: summonRequested.subscribe,
        companionPositionReset: positionReset.subscribe,
        companionDisplayChanged: displayChanged.subscribe,
        companionChatTargetChanged: chatTargetChanged.subscribe,
        companionThemeChanged: themeChanged.subscribe,
        companionLocaleChanged: localeChanged.subscribe,
        companionPointerChanged: pointerChanged.subscribe,
        companionPreferencesChanged: preferencesChanged.subscribe,
        companionMotionChanged: motionChanged.subscribe,
        companionPowerPaused: powerPaused.subscribe,
      },
    },
    emitPointerChanged: pointerChanged.emit,
    summon: () => summonRequested.emit(undefined),
    resetPosition,
    closeChat() {
      update({ talk: stepAdmiralTalk(snapshot.talk, { type: "close" }) });
      emitTalk();
    },
    emitDisplayChanged(next) {
      workArea = next;
      displayChanged.emit({ workArea, displays });
    },
    emitPowerPaused(paused) {
      update({ powerPaused: paused });
      powerPaused.emit({ paused });
    },
    emitThemeChanged: (theme) => themeChanged.emit({ theme }),
    emitLocaleChanged: (locale) => localeChanged.emit({ locale }),
    getSnapshot: () => snapshot,
    subscribeSnapshot: snapshotChanged.subscribe,
  };
}
