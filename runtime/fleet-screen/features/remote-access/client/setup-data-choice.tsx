import { useEffect, useRef, type RefObject } from "react";

import type { ServerSetupJob } from "../../../slots/index.js";
import { useT } from "../../../core/client/src/i18n/index.js";
import "./setup-data-choice.css";

/** 이전할지 새로 시작할지 묻는 단계에서 멈춘 일감. */
export function awaitsDataChoice(job: ServerSetupJob | null): boolean {
  return job?.result === null && job.step === "choose";
}

/** 그 머신에 이미 있는 데이터를 어떻게 할지 묻는 본문. 추가할 때와 업데이트 뒤가 같은 물음이다. */
export function SetupDataChoice({ job }: { readonly job: ServerSetupJob }) {
  const t = useT();
  return (
    <div className="add-host-body">
      <p className="add-host-lede">{t("screen.addDialog.choose.body")}</p>
      <p className="add-host-note">{t("screen.addDialog.choose.kept")}</p>
      {job.data?.inUse ? <p className="add-host-note">{t("screen.addDialog.choose.inUse")}</p> : null}
    </div>
  );
}

/** 새로 추가할 때는 새로 시작이, 이미 쓰던 콘솔이면 이전이 먼저 고를 만한 쪽이다. 어느 쪽도 사람이 눌러야 시작한다. */
export function SetupDataActions({ job, busy, cancelClass, submitClass, actionRef, onChoose }: {
  readonly job: ServerSetupJob;
  readonly busy: boolean;
  /** 단추 모양은 단추가 선 창(데스크톱 카드·폰 시트)이 정한다. */
  readonly cancelClass: string;
  readonly submitClass: string;
  readonly actionRef: RefObject<HTMLButtonElement | null>;
  readonly onChoose: (move: boolean) => void;
}) {
  const t = useT();
  const inUse = job.data?.inUse === true;
  const button = (move: boolean) => (
    <button ref={move === inUse ? actionRef : undefined} type="button" className={move === inUse ? submitClass : cancelClass} disabled={busy} onClick={() => onChoose(move)}>
      {t(move ? "screen.addDialog.choose.move" : "screen.addDialog.choose.fresh")}
    </button>
  );
  return inUse ? <>{button(false)}{button(true)}</> : <>{button(true)}{button(false)}</>;
}

/** 실제로 처리한 기록의 양. 나머지 데이터는 폴더 이름만 바뀌어 크기와 상관없다. */
export function SetupMoveProgress({ job }: { readonly job: ServerSetupJob }) {
  const t = useT();
  const { done, total } = job.data?.progress ?? { done: 0, total: 0 };
  const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
  return (
    <span className="setup-move-progress">
      <progress max={100} value={percent} aria-label={t("screen.addDialog.step.move.on")} />
      <span>{percent}%</span>
    </span>
  );
}

/** 답을 기다리는 일감이 생기면 추가 창을 한 번 연다. 닫으면 이번 실행에서는 다시 띄우지 않는다. */
export function useOpenForDataChoice(jobs: readonly ServerSetupJob[], open: (job: ServerSetupJob) => void): void {
  const waiting = jobs.find((job) => awaitsDataChoice(job) && !shown.has(`${job.via}:${job.address}`)) ?? null;
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!waiting) return;
    shown.add(`${waiting.via}:${waiting.address}`);
    openRef.current(waiting);
  }, [waiting]);
}
const shown = new Set<string>();
