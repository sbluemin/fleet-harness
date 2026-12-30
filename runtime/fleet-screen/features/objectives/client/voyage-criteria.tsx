import { useRef, useState, type ReactNode } from "react";
import { criterionSealed, type ObjectiveCriterion, type SealedVideo } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { openResultViewer } from "./evidence-viewer.js";
import { sealedVideoUrl } from "./file-urls.js";
import type { getT } from "./i18n/index.js";
import { LinkText } from "./link-text.js";
import { bytesLabel } from "./result-content.js";
import "./voyage-criteria.css";

type T = ReturnType<typeof getT>;

/** 항해 기준의 지금 상태 — 봉인은 판정이 아니라 증거가 담겼다는 뜻이다. 색이 아니라 말로 가른다. */
export function voyageCriterionState(criterion: ObjectiveCriterion): "open" | "sealed" | "returned" {
  return criterion.returned ? "returned" : criterionSealed(criterion) ? "sealed" : "open";
}
export const voyageStateLabel = (criterion: ObjectiveCriterion, t: T): string => t(`objectives.voyage.state.${voyageCriterionState(criterion)}`);

/** 봉인한 동영상 — 그 자리에서 재생한다. 브라우저가 틀지 못하는 형식이면 내려받기만 남긴다. */
export function SealedVideoPlayer({ objectiveId, video, t }: { readonly objectiveId: string; readonly video: SealedVideo; readonly t: T }) {
  const server = useOptionalActiveServerStore();
  const player = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const url = (download: boolean) => { const path = sealedVideoUrl(objectiveId, video.id, download); return server?.mediaUrl(path) ?? path; };
  const title = video.label ?? video.name;
  return (
    <figure className="objectives-voyage-video">
      {failed
        ? <p className="objectives-voyage-video-failed" role="status">{t("objectives.voyage.videoFailed")}</p>
        : <video ref={player} controls playsInline preload="metadata" src={url(false)} aria-label={title} onError={() => setFailed(true)} />}
      <figcaption>
        <span className="objectives-voyage-video-name">{title}</span>
        <span className="objectives-voyage-video-size">{bytesLabel(video.bytes)}</span>
        {failed ? null : (
          <button type="button" onClick={(event) => { player.current?.pause(); openResultViewer(objectiveId, video.id, event.currentTarget, { server }); }}>
            {t("objectives.voyage.videoEnlarge")}
          </button>
        )}
        <a href={url(true)} download={video.name}>{t("objectives.shared.download")}</a>
      </figcaption>
    </figure>
  );
}

/** 접혀 있어도 보이는 돌려보낸 이유. 돌려보낸 기준이 아니면 없다. */
export function VoyageReturnedReason({ criterion, t }: { readonly criterion: ObjectiveCriterion; readonly t: T }) {
  return criterion.returned ? (
    <p className="objectives-voyage-returned"><b>{t("objectives.voyage.returnedReason")}</b> <LinkText text={criterion.returned.reason} /></p>
  ) : null;
}

/** 기준을 펼친 내용 — 필요한 증거, 확인한 내용, 담은 증거, 바뀐 이유. 결과물 줄은 부르는 화면의 모양을 그대로 쓴다. */
export function VoyageCriterionDetail({ objectiveId, criterion, t, renderResult }: {
  readonly objectiveId: string;
  readonly criterion: ObjectiveCriterion;
  readonly t: T;
  readonly renderResult?: (resultId: string) => ReactNode;
}) {
  const { evidence, seal, returned, revised } = criterion;
  return (
    <div className="objectives-voyage-detail">
      <dl>
        {evidence ? <div><dt>{t("objectives.voyage.need")}</dt><dd>{t(`objectives.voyage.type.${evidence.type}`)} · <LinkText text={evidence.what} /></dd></div> : null}
        {seal ? <div><dt>{t(returned ? "objectives.voyage.previous" : "objectives.voyage.verified")}</dt><dd><LinkText text={seal.summary} /></dd></div> : null}
        {revised ? <div><dt>{t("objectives.voyage.revised")}</dt><dd><LinkText text={revised.reason} /><span className="objectives-voyage-before">{t("objectives.voyage.before", { text: revised.text })}</span></dd></div> : null}
      </dl>
      {seal ? (
        <div className="objectives-voyage-items">
          {seal.videos?.map((video) => <SealedVideoPlayer key={video.id} objectiveId={objectiveId} video={video} t={t} />)}
          {renderResult ? seal.resultIds.map(renderResult) : null}
        </div>
      ) : null}
    </div>
  );
}
