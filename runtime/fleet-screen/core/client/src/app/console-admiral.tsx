import { lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";

import { bindAdmiralChat, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../runtime/screen-context.js";
import { createCompanionChatTargetStore, type CompanionChatTarget } from "./companion-chat-target.js";

/** three.js와 대화창은 첫 화면이 선 뒤에 읽는다. */
const ConsoleAdmiralLayer = lazy(() => import("./console-admiral-layer.js"));

const NOTHING_CHOSEN = { openAsk: false, openPlan: false, openComposer: false, notice: null } as const;

let noticeSeq = 0;

/**
 * 콘솔 안의 제독. 바탕화면 컴패니언의 아바타와 대화창을 콘솔 화면 위에 그대로 세운다.
 * 콘솔 창이 떠 있는 동안 바탕화면 컴패니언은 스스로 숨는다.
 */
export function ConsoleAdmiralHost() {
  const server = useOptionalActiveServerStore();
  const status = useOptionalSlotValue(server?.connection.status ?? null, "closed");
  const enabled = useGlobalSettingsStore().state?.experiments.admiral === true;
  const { installed } = useAdmiralSnapshot();
  /** 숨김은 저장하지 않는다. 다시 열거나 콘솔을 새로 고치면 돌아온다. */
  const [store] = useState(() => createCompanionChatTargetStore({ hidden: false }));
  const ui = useSyncExternalStore(store.subscribe, store.get, store.get);
  const connectionId = server?.id ?? null;
  // 다른 서버에서 고른 것은 지금 서버의 제독에게 넘기지 않는다. 대화창은 열어 두고 대화부터 보인다.
  const shown = ui.connectionId === connectionId
    ? ui
    : { ...ui, ...NOTHING_CHOSEN };
  useEffect(() => {
    if (store.get().connectionId !== connectionId) store.update({ connectionId, ...NOTHING_CHOSEN });
  }, [connectionId, store]);

  const open = useCallback((target: Omit<CompanionChatTarget, "open" | "connectionId" | "notice"> & {
    readonly notice?: Omit<NonNullable<CompanionChatTarget["notice"]>, "seq"> | undefined;
  }) => {
    const { notice, ...rest } = target;
    store.update({ hidden: false });
    store.setTarget({ ...rest, open: true, connectionId, ...(notice ? { notice: { ...notice, seq: ++noticeSeq } } : {}) });
  }, [connectionId, store]);

  useEffect(() => bindAdmiralChat(open), [open]);

  if (!server || !enabled || !installed || (status !== "open" && status !== "reconnecting")) return null;
  return (
    <FeatureErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <ConsoleAdmiralLayer key={server.id} server={server} store={store} ui={shown} open={open} />
      </Suspense>
    </FeatureErrorBoundary>
  );
}
