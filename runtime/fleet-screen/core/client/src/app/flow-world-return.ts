import { enterTheWorld, getWorldStoreSnapshot, subscribeWorldStore, suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { getConversationSubject, subscribeConversationSubject } from "../../../../features/workbench/client/conversation/conversation-slots.js";
import { getConversationSurface, isConversationStageEmpty, subscribeConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { getActiveStageViewId, subscribeStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../integration/store.js";
import { getFleetLead, getFleetMachines, onEveryMachine, subscribeFleetLead } from "../runtime/fleet.js";
import { createServerBucket } from "../runtime/server-bucket.js";

/** 연 목표. 열린 대화는 함대에 하나다. */
const readActiveObjective = (): string | null =>
  getFleetMachines().map((server) => getServerConsoleState(server).activeObjectiveId).find((id) => id !== null) ?? null;

/**
 * 지금 가운데에 선 화면. 사람이 그사이 다른 곳으로 옮겼는지 견준다.
 * 대화창이나 빈 곳을 누르면 활성 목표가 잠깐 풀렸다 돌아오므로, 목표는 활성이 아니라 가운데 칸에 선 것을 본다.
 */
const readCenterScreen = (): string => {
  const surface = getConversationSurface();
  return JSON.stringify([
    location.pathname, getActiveStageViewId(), surface && [surface.surfaceId, surface.params, surface.nonce, surface.server?.id],
    // 화면을 막 걷은 동안 직전 목표의 React 효과가 아직 남아 있을 수 있다.
    isConversationStageEmpty() ? null : getConversationSubject()?.id ?? readActiveObjective(),
  ]);
};

interface WorldReturn {
  /** 플로우를 열 때 가운데에 서 있던 화면. 돌아갈 길이 없으면 `null`이다. */
  screen: string | null;
  stop: (() => void) | null;
}

function release(bucket: WorldReturn): void {
  bucket.screen = null;
  bucket.stop?.();
  bucket.stop = null;
}

/**
 * 더 월드에서 연 플로우의 돌아갈 길. 플로우를 닫으면 월드로 돌아가지만, 그사이 콘솔의 다른 화면으로 옮겼거나
 * 스스로 월드에 들어갔으면 끌고 가지 않는다. 한 번 놓은 길은 다시 잇지 않는다.
 */
const worldReturn = createServerBucket<WorldReturn>({
  key: "flow:world-return",
  create: () => ({ screen: null, stop: null }),
  dispose: release,
});
// 다른 함대로 가면 채팅창은 대화부터 보인다. 돌아와도 예전 월드로 끌고 가지 않는다.
subscribeFleetLead((_lead, previous) => { if (previous) release(worldReturn.of(previous)); });

/** 월드를 잠시 내리고 돌아갈 길을 남긴다. */
export function leaveWorldForFlow(): void {
  suspendTheWorld();
  const bucket = worldReturn.of(getFleetLead());
  release(bucket);
  const screen = readCenterScreen();
  bucket.screen = screen;
  const watch = (): void => {
    if (readCenterScreen() !== screen || getWorldStoreSnapshot().lifecycle !== "suspended") release(bucket);
  };
  const stops = [subscribeConversationSurface(watch), subscribeStageView(watch), subscribeConversationSubject(watch), onEveryMachine((server) => subscribeServerConsoleState(server, watch)), subscribeWorldStore(watch)];
  window.addEventListener("popstate", watch);
  bucket.stop = () => {
    window.removeEventListener("popstate", watch);
    for (const stop of stops) stop();
  };
}

/** 돌아갈 길이 남아 있으면 월드로 돌아간다. */
export function returnToWorldFromFlow(): boolean {
  const bucket = worldReturn.of(getFleetLead());
  if (bucket.screen === null) return false;
  release(bucket);
  if (getWorldStoreSnapshot().lifecycle !== "suspended") return false;
  enterTheWorld({ reducedMotion: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true });
  return true;
}
