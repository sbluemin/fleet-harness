import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";

import { StandInComposer } from "../../../../features/execution/client/agent/chat/group/index.js";
import { measureOf } from "../../../../features/execution/client/agent/chat/group/context-rail.js";
import { hasGroupComposerDraft } from "../../../../features/execution/client/agent/chat/group/group-composer.js";
import { useGroupClusters, useParticipantContexts } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { commanderLive, FreshObjectiveBody } from "../../../../features/objectives/client/fresh-conversation.js";
import { getT } from "../../../../features/objectives/client/i18n/index.js";
import { subscribeObjectiveOrFinished } from "../../../../features/objectives/client/objectives-state.js";
import { KeyedAvatar, objectiveRecordMongleState } from "../../../../features/commodore/client/avatars/avatars.js";
import type { ContextRailSession } from "../../../../features/workbench/shared/context-rail.js";
import { useConsoleState } from "../hooks/use-store.js";
import { findFleetObjective, fleetObjectives, fleetRecords } from "../integration/fleet-read.js";
import { MachineScope } from "../runtime/machine-scope.js";
import type { ServerStore } from "../runtime/server-store.js";

/** 제독 대화창에서 말하는 지휘관 하나. 시작 전이거나 보관된 목표도 같은 자리에 선다. */
export interface CompanionCommander {
  readonly objectiveId: string;
  /** 그 목표가 사는 머신. */
  readonly server: ServerStore;
  readonly commodoreId: string | null;
  readonly title: string;
  readonly mode: ExecutionMode | undefined;
  readonly draft?: boolean;
  readonly done: boolean;
}

/** 지금 상대와 함대의 다른 지휘관들. 목록에는 자기 사령관 아래에 선다. */
export function useCompanionCommanders(currentId: string | null, language: "en" | "ko"): readonly CompanionCommander[] {
  const objectives = fleetObjectives.use();
  const records = fleetRecords.use();
  const readCurrent = () => currentId ? findFleetObjective(currentId)?.item ?? null : null;
  const current = useSyncExternalStore(subscribeObjectiveOrFinished, readCurrent, () => null);
  return useMemo(() => {
    const record = currentId ? records.find(({ item }) => item.id === currentId) : undefined;
    const server = currentId ? findFleetObjective(currentId)?.server ?? record?.server ?? null : null;
    return [
      ...(currentId && server ? [{
        objectiveId: currentId,
        server,
        commodoreId: current?.commodoreId ?? record?.item.commodoreId ?? null,
        title: current?.title || record?.item.title || getT(language)("objectives.commander.title"),
        mode: current?.executionMode ?? record?.item.executionMode,
        done: Boolean(current?.done),
      }] : []),
      ...objectives.filter(({ item }) => item.id !== currentId).map(({ server, item: objective }) => ({
        objectiveId: objective.id,
        server,
        draft: hasGroupComposerDraft(objective.id, server),
        commodoreId: objective.commodoreId,
        title: objective.title,
        mode: objective.executionMode,
        done: Boolean(objective.done),
      })),
    ];
  }, [current, currentId, language, objectives, records]);
}

export function CommanderFace(props: { readonly commander: CompanionCommander; readonly size: number }) {
  return <MachineScope machine={props.commander.server}><OwnCommanderFace {...props} /></MachineScope>;
}

function OwnCommanderFace({ commander: { objectiveId, server, title, done }, size }: { readonly commander: CompanionCommander; readonly size: number }) {
  const state = useConsoleState();
  const clusters = useGroupClusters();
  return (
    <KeyedAvatar
      avatarKey={objectiveRecordAvatarKey(objectiveId)}
      role="commander"
      state={commanderLive(objectiveId, server) ? objectiveRecordMongleState(objectiveId, state, clusters) : done ? "done" : "fresh"}
      activityObjectiveId={objectiveId}
      size={size}
      label={title}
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

/** 아직 시작하지 않았거나 보관된 목표. 개시 후에는 다른 진입점과 같은 목표 본문으로 넘어간다. */
export function FreshCommanderBody({ objectiveId, language, onGone }: {
  readonly objectiveId: string;
  readonly language: "en" | "ko";
  /** 목표가 지워졌다. */
  readonly onGone: () => void;
}): ReactNode {
  const archived = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => Boolean(findFleetObjective(objectiveId)?.item.archived),
    () => false,
  );
  return (
    <FreshObjectiveBody
      objectiveId={objectiveId}
      language={language}
      onClose={onGone}
      inChat
      composer={archived ? undefined : () => <StandInComposer rootId={objectiveId} language={language} />}
    />
  );
}
