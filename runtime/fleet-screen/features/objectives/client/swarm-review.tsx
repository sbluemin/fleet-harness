import { useState } from "react";
import type { Objective, SwarmReport } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { sharedFileUrl } from "./file-urls.js";
import { adoptedFollowups, type FollowupBatchItem } from "./followups.js";
import type { getT } from "./i18n/index.js";
import { LinkText } from "./link-text.js";
import { SharedFileTextContent, sharedFolderPreviewable } from "./result-content.js";
import { useSharedFolder } from "./shared-folder-count.js";

type T = ReturnType<typeof getT>;

export function ReviewFiles({ objective, report, t }: {
  readonly objective: Objective;
  readonly report?: SwarmReport | null;
  readonly t: T;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const { list, failed } = useSharedFolder(objective, true);
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const files = report?.files ?? [];
  const byPath = new Map(list?.entries.map((entry) => [entry.path, entry] as const));
  const others = [...byPath.keys()].filter((path) => !files.includes(path));
  const renderFile = (path: string, submitted: boolean) => {
    const entry = byPath.get(path);
    if (!entry) return (
      <p key={path} className="objectives-packet-hold-text">
        {path} · {t(failed ? "objectives.shared.failed" : !list ? "objectives.results.loading" : list.truncated ? "objectives.shared.truncated" : "objectives.packet.missingFile")}
      </p>
    );
    const preview = sharedFolderPreviewable(entry);
    const url = sharedFileUrl(objective.id, path, !preview);
    const href = server?.mediaUrl(url) ?? url;
    if (!preview) return (
      <a key={path} className="objectives-packet-evidence-btn" href={href} download>{path} · {t("objectives.shared.download")}</a>
    );
    const open = expanded === path;
    return (
      <div className="objectives-packet-submission" key={path}>
        <button type="button" className="objectives-packet-evidence-btn" aria-expanded={open} onClick={() => setExpanded(open ? null : path)}>
          {open || submitted ? <>{path} · {t(open ? "objectives.packet.missionsLess" : "objectives.packet.openSubmission")}</> : t("objectives.shared.openAria", { name: path })}
        </button>
        {open && (entry.kind === "image"
          ? <img src={href} alt={path} />
          : <SharedFileTextContent key={entry.modifiedAt} objectiveId={objective.id} entry={entry} t={t} plain loadMoreLabel={t("objectives.packet.loadMore")} />)}
      </div>
    );
  };
  if (!report && !others.length && !failed && !list?.truncated) return null;
  return (
    <div className="objectives-packet-subblock">
      {report?.summary.map((line, i) => <p key={i} className="objectives-packet-hold-text"><LinkText text={line} /></p>)}
      {files.map((path) => renderFile(path, true))}
      {failed && !files.length && <p className="objectives-packet-empty">{t("objectives.shared.failed")}</p>}
      {others.length > 0 && (
        <details className="objectives-packet-followup" onToggle={(event) => setShowOthers(event.currentTarget.open)}>
          <summary>{t("objectives.shared.title")} ({others.length})</summary>
          <div className="objectives-packet-subblock">
            {showOthers && others.map((path) => renderFile(path, false))}
          </div>
        </details>
      )}
      {list?.truncated && <p className="objectives-packet-empty">{t("objectives.shared.truncated")}</p>}
    </div>
  );
}

function AdoptedFollowups({ items, t }: { readonly items: readonly FollowupBatchItem[]; readonly t: T }) {
  return <>{items.map(({ candidateId, state, snapshot }) => (
    <div key={candidateId} className="objectives-packet-hold-text">
      {snapshot.title} · {t(state === "created" ? "objectives.packet.adopted" : `objectives.followup.${state}`)}
      <details className="objectives-packet-followup">
        <summary>{t("objectives.packet.viewFollowup")}</summary>
        {[snapshot.summary, snapshot.userImpact, snapshot.brief].filter(Boolean).map((line, i) => <p key={i}><LinkText text={line} /></p>)}
      </details>
    </div>
  ))}</>;
}

export function reviewInfo(objective: Objective) {
  const report = objective.executionMode === "swarm" ? objective.swarmReport : null;
  const adopted = objective.awaitingReview && objective.executionMode !== "voyage" ? adoptedFollowups(objective) : [];
  const compact = Boolean(objective.awaitingReview && !objective.done && (report || adopted.length));
  const label = !compact ? "objectives.review.complete" : adopted.length ? "objectives.packet.completeOriginal" : "objectives.packet.completeReview";
  return { report, adopted, compact, label } as const;
}

export function ReviewSummary({ objective, t }: { readonly objective: Objective; readonly t: T }) {
  const { report, adopted, compact } = reviewInfo(objective);
  if (!compact) return null;
  return (
    <>
      <ReviewFiles key={objective.id} objective={objective} report={report} t={t} />
      <AdoptedFollowups items={adopted} t={t} />
    </>
  );
}
