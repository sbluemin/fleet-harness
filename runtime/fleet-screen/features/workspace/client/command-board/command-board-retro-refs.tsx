import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Objective, Retrospective as ObjectiveRetrospective } from "@fleet-console/protocol/features/objectives/shared/types";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { getT as getObjectivesT } from "../../../objectives/client/i18n/index.js";
import {
  findAnyObjective,
  loadObjective,
  subscribeObjectiveOrFinished,
} from "../../../objectives/client/objectives-state.js";
import { Retrospective, type RetroPair } from "../../../objectives/client/retrospective.js";

type ObjectiveRetrospectiveRef = NonNullable<Objective["retrospectiveRefs"]>[number];

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
  </svg>
);

/** 시작 전 카드 앞면 표시 여부 — 계획 위임으로 열이 바뀌어도 실제 개시·완료 전까지 표시한다. */
export function shouldShowCardRetroRefsButton(objective: Objective): boolean {
  return objective.commenced !== true
    && objective.done === null
    && (objective.retrospectiveRefs?.length ?? 0) > 0;
}

function groupBySource(refs: readonly ObjectiveRetrospectiveRef[]) {
  const bySource = new Map<string, ObjectiveRetrospectiveRef[]>();
  for (const ref of refs) {
    const list = bySource.get(ref.sourceObjectiveId);
    if (list) list.push(ref);
    else bySource.set(ref.sourceObjectiveId, [ref]);
  }
  return [...bySource.entries()].map(([sourceObjectiveId, items]) => ({ sourceObjectiveId, refs: items }));
}

function findMatchingRetrospective(source: Objective, handoffAt: number): ObjectiveRetrospective | null {
  if (source.handoff?.by === "commander" && source.handoff.at === handoffAt && source.handoff.retrospective) {
    return source.handoff.retrospective;
  }
  const extensions = source.extensions ?? [];
  for (let i = extensions.length - 1; i >= 0; i -= 1) {
    const previous = extensions[i]?.previousHandoff;
    if (previous?.by === "commander" && previous.at === handoffAt) return previous.retrospective;
  }
  const actions = source.actions ?? [];
  for (let i = actions.length - 1; i >= 0; i -= 1) {
    const entry = actions[i];
    if (entry?.kind === "hand-off" && entry.handoff?.by === "commander" && entry.handoff.at === handoffAt) {
      return entry.handoff.retrospective;
    }
  }
  return null;
}

function resolveSourcePairs(
  source: Objective,
  ownerCommodoreId: string,
  targetObjectiveId: string,
  refs: readonly ObjectiveRetrospectiveRef[],
): { readonly kind: "missing" } | { readonly kind: "resolved"; readonly title: string; readonly archived: boolean; readonly pairs: readonly RetroPair[]; readonly missingCount: number } {
  if (source.removed !== null || source.commodoreId !== ownerCommodoreId || source.id === targetObjectiveId) {
    return { kind: "missing" };
  }
  const pairs: RetroPair[] = [];
  let missingCount = 0;
  for (const ref of refs) {
    const item = findMatchingRetrospective(source, ref.handoffAt)?.fellShort[ref.index];
    if (item) pairs.push({ text: item.point, aside: item.ifOnly });
    else missingCount += 1;
  }
  return { kind: "resolved", title: source.title, archived: Boolean(source.archived), pairs, missingCount };
}

function isPermanentMissingError(error: unknown): boolean {
  if (error instanceof Error && (error.message === "unknown_objective" || error.message === "objective_removed")) {
    return true;
  }
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

function AppliedRetrospectiveSource({
  sourceObjectiveId,
  refs,
  ownerCommodoreId,
  targetObjectiveId,
  open,
  language,
  onOpenSource,
}: {
  readonly sourceObjectiveId: string;
  readonly refs: readonly ObjectiveRetrospectiveRef[];
  readonly ownerCommodoreId: string;
  readonly targetObjectiveId: string;
  readonly open: boolean;
  readonly language: "en" | "ko";
  readonly onOpenSource: (sourceObjectiveId: string) => void;
}) {
  const t = useT();
  const ot = useMemo(() => getObjectivesT(language), [language]);
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();

  const readSource = useCallback(
    () => findAnyObjective(sourceObjectiveId, activeServer),
    [activeServer, sourceObjectiveId],
  );
  const source = useSyncExternalStore(subscribeObjectiveOrFinished, readSource, readSource);

  const [status, setStatus] = useState<"idle" | "loading" | "error" | "missing">("idle");
  const [attemptNonce, setAttemptNonce] = useState(0);
  const lastRunNonceRef = useRef(-1);
  const isSelfRef = sourceObjectiveId === targetObjectiveId;

  useEffect(() => {
    if (source !== null) {
      // 캐시 수화 뒤 소스가 삭제·영구삭제되면 다시 조회해 소실 상태로 전환한다.
      lastRunNonceRef.current = -1;
      setStatus("idle");
      return;
    }
    if (!open) return;
    if (isSelfRef) {
      setStatus("missing");
      return;
    }
    if (lastRunNonceRef.current === attemptNonce) return;

    lastRunNonceRef.current = attemptNonce;
    let active = true;
    let settled = false;
    setStatus("loading");
    void loadObjective(sourceObjectiveId, activeServer)
      .then((loaded) => {
        settled = true;
        if (!active) return;
        const hydrated = findAnyObjective(sourceObjectiveId, activeServer);
        if (!hydrated || loaded.removed !== null || loaded.commodoreId !== ownerCommodoreId) {
          setStatus("missing");
          return;
        }
        setStatus("idle");
      })
      .catch((error: unknown) => {
        settled = true;
        if (!active) return;
        setStatus(isPermanentMissingError(error) ? "missing" : "error");
      });
    return () => {
      active = false;
      if (!settled && lastRunNonceRef.current === attemptNonce) lastRunNonceRef.current = -1;
    };
  }, [activeServer, attemptNonce, isSelfRef, open, ownerCommodoreId, source, sourceObjectiveId]);

  if (source) {
    const resolved = resolveSourcePairs(source, ownerCommodoreId, targetObjectiveId, refs);
    if (resolved.kind === "missing") {
      return (
        <div className="command-board-sheet-retro-source" data-retro-source={sourceObjectiveId} data-retro-state="missing">
          <p className="command-board-sheet-retro-state">{t("commandBoard.sheet.retroRefsUnavailable")}</p>
        </div>
      );
    }
    return (
      <div className="command-board-sheet-retro-source" data-retro-source={sourceObjectiveId} data-retro-state="resolved">
        <div className="command-board-sheet-retro-head">
          <button
            type="button"
            className="command-board-link-btn command-board-sheet-retro-link"
            title={resolved.title}
            onClick={() => onOpenSource(source.id)}
          >
            <span className="command-board-sheet-retro-title"><SwarmGlyph mode={source.executionMode} />{resolved.title}</span>
            <ExternalGlyph />
          </button>
          {resolved.archived ? <span className="command-board-sheet-sec-meta">{t("commandBoard.sheet.retroRefsArchived")}</span> : null}
        </div>
        {resolved.pairs.length > 0 ? <Retrospective t={ot} by="commander" good={[]} regret={resolved.pairs} /> : null}
        {resolved.missingCount > 0 ? (
          <p className="command-board-sheet-retro-state">
            {resolved.pairs.length === 0
              ? t("commandBoard.sheet.retroRefsUnavailable")
              : t("commandBoard.sheet.retroRefsPartialMissing", { n: resolved.missingCount })}
          </p>
        ) : null}
      </div>
    );
  }

  if (status === "missing" || isSelfRef) {
    return (
      <div className="command-board-sheet-retro-source" data-retro-source={sourceObjectiveId} data-retro-state="missing">
        <p className="command-board-sheet-retro-state">{t("commandBoard.sheet.retroRefsUnavailable")}</p>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="command-board-sheet-retro-source" data-retro-source={sourceObjectiveId} data-retro-state="error">
        <div className="command-board-sheet-retro-state is-error" role="status">
          <span>{t("commandBoard.sheet.retroRefsLoadFailed")}</span>
          <button type="button" className="command-board-link-btn" onClick={() => setAttemptNonce((n) => n + 1)}>
            {t("commandBoard.sheet.retroRefsRetry")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="command-board-sheet-retro-source" data-retro-source={sourceObjectiveId} data-retro-state="loading">
      <p className="command-board-sheet-retro-state">{ot("objectives.results.loading")}</p>
    </div>
  );
}

/** 카드 상세(브리핑 아래)에 출처별로 선택된 지난 아쉬움 원문을 기존 `Retrospective`로 표시한다. */
export function AppliedRetrospectivesList({
  objective,
  refs,
  open,
  language,
  onOpenSource,
}: {
  readonly objective: Objective;
  readonly refs: readonly ObjectiveRetrospectiveRef[];
  readonly open: boolean;
  readonly language: "en" | "ko";
  readonly onOpenSource: (sourceObjectiveId: string) => void;
}) {
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();
  const groups = useMemo(() => groupBySource(refs), [refs]);

  return (
    <div className="command-board-sheet-retro-list">
      {groups.map((group) => (
        <AppliedRetrospectiveSource
          key={`${activeServer?.id ?? ""}:${objective.id}:${group.sourceObjectiveId}`}
          sourceObjectiveId={group.sourceObjectiveId}
          refs={group.refs}
          ownerCommodoreId={objective.commodoreId}
          targetObjectiveId={objective.id}
          open={open}
          language={language}
          onOpenSource={onOpenSource}
        />
      ))}
    </div>
  );
}
