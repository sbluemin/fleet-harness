import { useLayoutEffect, useRef, useState } from "react";
import { missionTitle, type Objective, type ObjectiveMission, type ObjectiveResult, type SealedVideo } from "@fleet-console/protocol/features/objectives/shared/types";
import { openResultViewer, type EvidenceViewerCallbacks } from "../../../objectives/client/evidence-viewer.js";
import type { getT } from "../../../objectives/client/i18n/index.js";
import { LinkText } from "../../../objectives/client/link-text.js";
import { SealedVideoPlayer } from "../../../objectives/client/voyage-criteria.js";

type Props = {
  objective: Objective;
  t: ReturnType<typeof getT>;
  callbacks: () => EvidenceViewerCallbacks;
};

export function ReviewEvidence({ objective, ...props }: Props) {
  const assigned = new Set<string>();
  const linked = new Set<string>();
  const groups = objective.criteria.map((criterion, index) => {
    const seal = criterion.seal;
    if (!seal) return null;
    const results = objective.results.filter(result => seal.resultIds.includes(result.id));
    for (const result of results) {
      assigned.add(result.id);
      if (result.sourceMissionId) linked.add(result.sourceMissionId);
    }
    const missions = objective.missions.filter(mission => results.some(result => result.sourceMissionId === mission.id));
    return <EvidenceGroup key={criterion.id} {...props} objective={objective} title={`${index + 1}. ${criterion.text}`}
      videos={seal.videos ?? []} results={results} missions={missions} summary={seal.summary} />;
  });
  // 기준과 연결되지 않은 결과와 기록은 목표 단위로만 보여 준다.
  return <>
    {groups}
    <EvidenceGroup {...props} objective={objective} results={objective.results.filter(result => !assigned.has(result.id))}
      missions={objective.missions.filter(mission => !linked.has(mission.id))} videos={[]} />
  </>;
}

function EvidenceGroup({ objective, t, callbacks, title, results, videos, missions, summary }: Props & {
  title?: string;
  summary?: string;
  results: readonly ObjectiveResult[];
  videos: readonly SealedVideo[];
  missions: readonly ObjectiveMission[];
}) {
  const [selected, setSelected] = useState("");
  const [panel, setPanel] = useState<"videos" | "records" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (panel) dialog.current?.showModal();
  }, [panel]);

  const images = results.filter(result => result.kind === "evidence" && result.mediaType.startsWith("image/"));
  const prs = results.filter(result => result.kind === "pr");
  const other = results.filter(result => result.kind !== "pr" && !images.includes(result));
  const count = missions.reduce((n, mission) => n + mission.records.length, 0);
  if (!results.length && !videos.length && !count) return null;
  const current = images.find(result => result.id === selected) ?? images[0];
  const link = (items: ObjectiveResult[], label: string) => {
    const start = items.find(result => result.id === selected) ?? items[0];
    if (!start) return null;
    return <button type="button" onClick={event => openResultViewer(objective.id, start.id, event.currentTarget, {
      ...callbacks(), onSelectResult: setSelected,
    })}>{label}</button>;
  };
  const videoLabel = t("objectives.review.videos", { n: videos.length });
  const recordsLabel = t("objectives.review.records", { n: count });
  const caption = current?.note || summary || current?.label;
  return <div className="command-board-sheet-review">
    {title && <strong>{title}</strong>}
    <div className="command-board-sheet-review-links">
      {link(images, t("objectives.review.images", { n: images.length }))}
      {videos.length > 0 && <button type="button" onClick={() => setPanel("videos")}>{videoLabel}</button>}
      {count > 0 && <button type="button" onClick={() => setPanel("records")}>{recordsLabel}</button>}
      {link(prs, `${t("objectives.results.prs")} ${prs.length}`)}
      {link(other, t("objectives.review.other", { n: other.length }))}
    </div>
    {current && caption && <span aria-live="polite">{images.length > 1 && `${images.indexOf(current) + 1}/${images.length} · `}{caption}</span>}
    {panel && <dialog ref={dialog} className="command-board-sheet-review-dialog"
      aria-label={panel === "videos" ? videoLabel : recordsLabel} onClose={() => setPanel(null)}>
      <button type="button" onClick={() => dialog.current?.close()}>{t("objectives.review.back")}</button>
      {panel === "videos" ? videos.map(video => (
        <SealedVideoPlayer key={video.id} objectiveId={objective.id} video={video} t={t} />
      )) : missions.map(mission => mission.records.length > 0 && (
        <section key={mission.id}>
          <strong>{missionTitle(mission)}</strong>
          {mission.records.map(record => (
            <p key={record.id}><LinkText text={record.lines.join("\n")} /></p>
          ))}
        </section>
      ))}
    </dialog>}
  </div>;
}
