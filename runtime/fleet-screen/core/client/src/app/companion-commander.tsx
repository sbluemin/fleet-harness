import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { objectiveRecordAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";

import { CommanderConversation, StandInComposer } from "../../../../features/execution/client/agent/chat/group/index.js";
import { measureOf } from "../../../../features/execution/client/agent/chat/group/context-rail.js";
import { hasGroupComposerDraft } from "../../../../features/execution/client/agent/chat/group/group-composer.js";
import { useGroupClusters, useParticipantContexts } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { commanderLive, FreshObjectiveBody } from "../../../../features/objectives/client/fresh-conversation.js";
import { getT } from "../../../../features/objectives/client/i18n/index.js";
import { findAnyObjective, subscribeObjective, subscribeObjectiveOrFinished, useAllObjectives } from "../../../../features/objectives/client/objectives-state.js";
import { KeyedAvatar, objectiveRecordMongleState } from "../../../../features/workspace/client/avatars.js";
import type { ContextRailSession } from "../../../../features/workspace/shared/context-rail.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useHostCapabilities } from "../integration/use-host-capabilities.js";

/** 제독 대화창에서 말하는 지휘관 하나. 시작 전이거나 보관된 목표도 같은 자리에 선다. */
export interface CompanionCommander {
  readonly objectiveId: string;
  readonly commodoreId: string | null;
  readonly title: string;
  readonly mode: ExecutionMode | undefined;
  readonly draft?: boolean;
  readonly state: MongleState;
}

const NO_COMMANDERS: readonly CompanionCommander[] = [];

/** 지금 상대와 다른 지휘관들. 목록에는 자기 사령관 아래에 선다. */
export function useCompanionCommanders(currentId: string | null, language: "en" | "ko"): readonly CompanionCommander[] {
  const objectives = useAllObjectives();
  const state = useConsoleState();
  const clusters = useGroupClusters();
  const current = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => currentId ? findAnyObjective(currentId) : null,
    () => null,
  );
  return useMemo(() => {
    const others = objectives.filter(({ id }) => id !== currentId);
    if (!currentId && others.length === 0) return NO_COMMANDERS;
    const faceOf = (id: string, done: boolean, started: boolean): MongleState =>
      started ? objectiveRecordMongleState(id, state, clusters) : done ? "done" : "fresh";
    const record = currentId ? state.objectiveRecords.find(({ id }) => id === currentId) : undefined;
    return [
      ...(currentId ? [{
        objectiveId: currentId,
        commodoreId: current?.commodoreId ?? record?.commodoreId ?? null,
        title: current?.title || record?.title || getT(language)("objectives.commander.title"),
        mode: current?.executionMode ?? record?.executionMode,
        state: faceOf(currentId, Boolean(current?.done), commanderLive(currentId)),
      }] : []),
      ...others.map((objective) => ({
        objectiveId: objective.id,
        draft: hasGroupComposerDraft(objective.id),
        commodoreId: objective.commodoreId,
        title: objective.title,
        mode: objective.executionMode,
        state: faceOf(objective.id, Boolean(objective.done), commanderLive(objective.id)),
      })),
    ];
  }, [clusters, current, currentId, language, objectives, state]);
}

export function CommanderFace({ commander, size }: { readonly commander: CompanionCommander; readonly size: number }) {
  return (
    <KeyedAvatar
      avatarKey={objectiveRecordAvatarKey(commander.objectiveId)}
      role="commander"
      state={commander.state}
      activityObjectiveId={commander.objectiveId}
      size={size}
      label={commander.title}
      decorative
      figure={size >= 80}
    />
  );
}

/** 이름표가 보일 지휘관의 컨텍스트. 구성원의 것은 오른쪽 레일이 맡는다. */
export function useCommanderSession(commander: CompanionCommander | null): ContextRailSession | null {
  const contexts = useParticipantContexts(commander?.objectiveId ?? null);
  return commander && {
    id: commander.objectiveId,
    name: commander.title,
    role: "commander",
    measure: measureOf(contexts.get(commander.objectiveId) ?? null),
    focus: true,
  };
}

/** 지휘관이 서 있으면 그 대화를, 아직 시작하지 않았거나 보관됐으면 시작 화면을 세운다. 개시하면 그 자리에서 대화로 이어진다. */
export function CompanionCommanderBody({ objectiveId, language, narrow, onGone }: {
  readonly objectiveId: string;
  readonly language: "en" | "ko";
  readonly narrow: boolean;
  /** 목표가 지워졌다. */
  readonly onGone: () => void;
}): ReactNode {
  const { navigate } = useHostCapabilities();
  const root = useConsoleState().objectiveRecords.find(({ id }) => id === objectiveId);
  const live = useSyncExternalStore(subscribeObjective, () => commanderLive(objectiveId), () => false);
  const archived = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => Boolean(findAnyObjective(objectiveId)?.archived),
    () => false,
  );
  if (live && root) return <CommanderConversation root={root} language={language} narrow={narrow} navigate={navigate} />;
  return (
    <FreshObjectiveBody
      objectiveId={objectiveId}
      language={language}
      onClose={onGone}
      onLive={stay}
      composer={archived ? undefined : () => <StandInComposer rootId={objectiveId} language={language} />}
    />
  );
}

/** 지휘관이 서면 이 창이 스스로 대화로 바꾼다. */
function stay(): void {}
