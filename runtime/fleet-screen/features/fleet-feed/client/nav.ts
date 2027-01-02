import { useSyncExternalStore } from "react";
import { FLEET_FEED_ROW_ID } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { clearObjectiveSelection } from "../../../core/client/src/integration/store.js";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { getConversationSurface, openConversationSurface } from "../../workbench/client/conversation/conversation-surface-store.js";
import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";

/** 가운데 화면의 대화 종류. 저장된 자리와 목록의 줄이 이 이름을 쓴다. */
export const FLEET_FEED_SURFACE_ID = FLEET_FEED_ROW_ID;
/** 읽던 자리의 이름. 첫 사령관이나 제독의 자리를 덮지 않게 이 대화만의 것을 쓴다. */
export const FLEET_FEED_READING_PLACE = "fleet-feed";
/** 쓰던 글의 이름. */
export const FLEET_FEED_DRAFT_KEY = "fleet-feed";

let conversation: ClientConversationCapability | undefined;
export function connectFleetFeedConversation(port: ClientConversationCapability | undefined): () => void {
  conversation = port;
  return () => { if (conversation === port) conversation = undefined; };
}

const listeners = createListenerSet();
/** 전체 채팅에서 얼굴을 눌러 간 상대. 그 상대와 말하는 동안 돌아가는 단추가 전체 채팅으로 데려간다. */
let left: { readonly key: string } | null = null;

export const isFleetFeedOpen = (): boolean => getConversationSurface()?.surfaceId === FLEET_FEED_SURFACE_ID;

/** 콘솔과 바탕화면의 가운데에 전체 채팅을 세운다. */
export function openFleetFeed(): void {
  left = null;
  clearObjectiveSelection();
  const lead = getFleetLead();
  if (conversation) conversation.open(FLEET_FEED_SURFACE_ID, {}, lead);
  else openConversationSurface(FLEET_FEED_SURFACE_ID, {}, lead);
  listeners.emit();
}

/** 지금 여는 상대가 전체 채팅에서 온 길임을 남긴다. `key`는 사령관·목표의 id, 제독이면 `admiral`이다. */
export function leaveFleetFeedFor(key: string): void {
  left = { key };
  listeners.emit();
}

/** `key`와 말하는 중이고 전체 채팅에서 왔으면 참이다. */
export const cameFromFleetFeed = (key: string): boolean => left?.key === key;

/** 다른 상대로 옮겼다. 돌아갈 자리는 사라진다. */
export function forgetFleetFeedOrigin(): void {
  if (!left) return;
  left = null;
  listeners.emit();
}

const readOrigin = (): string | null => left?.key ?? null;
/** 온 길이 바뀌면 다시 그린다. */
export const useFleetFeedOrigin = (): string | null => useSyncExternalStore(listeners.subscribe, readOrigin, readOrigin);
