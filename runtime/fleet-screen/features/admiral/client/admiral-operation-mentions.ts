import { useCallback, useEffect, useMemo, useState } from "react";
import { compareTasksNewestFirst, isTaskVisibleByDefault, type AdmiralDelegation, type AdmiralTask } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { OperationMention, OperationMentionSource } from "../../commodore/client/operation-mentions.js";
import { fetchAdmiralTaskHistory, nextAdmiralTaskExpiryDelayMs, useAdmiralSnapshot } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

const URGENCY: Readonly<Record<AdmiralTask["status"], number>> = { attention: 0, active: 1, completed: 2, cancelled: 2, closed: 2 };

function toMentions(tasks: readonly AdmiralTask[], delegations: readonly AdmiralDelegation[], language: AdmiralLanguage): readonly OperationMention[] {
  const t = getAdmiralT(language);
  const crewOf = new Map<string, string[]>();
  for (const { taskId, taskforceName, commodoreAlias } of delegations) {
    const crew = crewOf.get(taskId);
    const name = taskforceName ?? commodoreAlias;
    if (crew) crew.push(name);
    else crewOf.set(taskId, [name]);
  }
  const statusOf = (task: AdmiralTask): Pick<OperationMention, "statusLabel" | "tone"> => {
    if (task.archivedAt !== undefined || task.status === "closed") return { statusLabel: t("admiral.rail.archivedTag"), tone: "archived" };
    if (task.status === "attention") return { statusLabel: t("admiral.status.waiting_input"), tone: "stalled" };
    if (task.status === "active") return { statusLabel: t("admiral.status.working"), tone: "running" };
    if (task.status === "cancelled") return { statusLabel: t("admiral.status.cancelled"), tone: "archived" };
    return { statusLabel: t("admiral.status.completed"), tone: "done" };
  };
  return tasks.map((task) => ({
    id: task.id, title: task.title, description: task.description, emoji: task.emoji, ...statusOf(task),
    searchText: [task.description, ...(crewOf.get(task.id) ?? [])].join("\n"),
  }));
}

/** 제독 입력창의 `@` 작전 목록. */
export function useAdmiralOperationMentions(language: AdmiralLanguage): OperationMentionSource {
  const { state, connectionEpoch } = useAdmiralSnapshot();
  const tasks = state?.tasks;
  const delegations = state?.delegations;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const delay = nextAdmiralTaskExpiryDelayMs(tasks ?? []);
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [tasks, now]);
  const recent = useMemo(() => toMentions(
    (tasks ?? []).filter((task) => isTaskVisibleByDefault(task, now))
      .sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || compareTasksNewestFirst(a, b)),
    delegations ?? [], language,
  ), [tasks, delegations, now, language]);
  // 서버를 바꾸면 앞 서버에서 찾은 작전을 버리고 다시 찾는다.
  const search = useCallback(async (query: string) => {
    const page = await fetchAdmiralTaskHistory({ query });
    return page ? toMentions(page.tasks, page.delegations, language) : [];
  }, [language, connectionEpoch]);
  return useMemo(() => ({ recent, search }), [recent, search]);
}
