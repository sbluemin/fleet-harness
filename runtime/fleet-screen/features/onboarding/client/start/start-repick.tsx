import { useEffect } from "react";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

import { openOnboarding } from "../../../../core/client/src/integration/store.js";
import { startCopy } from "./start-copy.js";
import { useStartOnboardingHost } from "./start-host.js";
import { saveStartProgress, START_PROVIDER_NAME, useStartProgress } from "./start-progress.js";
import "./start-repick.css";

/**
 * 첫 부탁의 답장이 실패했을 때 실패 카드 아래에 서는 길. 보낸 부탁은 대화에 그대로 두고, 온보딩의 AI 고르기로 돌아간다.
 * 첫 답장을 받으면 온보딩은 끝난 것이므로 기록을 지우고 다시 나오지 않는다.
 */
export function StartRepick({ commodoreId, entries, language }: {
  readonly commodoreId: string;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly language: "ko" | "en";
}) {
  const host = useStartOnboardingHost();
  const progress = useStartProgress();
  const waiting = host && progress?.step === "sent" && progress.commodoreId === commodoreId;
  const answered = entries.some((entry) => entry.kind === "text" || (entry.kind === "result" && entry.outcome === "ok"));
  useEffect(() => { if (waiting && answered) saveStartProgress(null); }, [answered, waiting]);
  const last = entries.findLast((entry) => entry.kind === "error" || entry.kind === "wake");
  if (!waiting || answered || last?.kind !== "error") return null;
  const copy = startCopy(language);
  return (
    <div className="start-repick" role="status">
      <span>{copy.unanswered(progress.provider ? START_PROVIDER_NAME[progress.provider] : null)}</span>
      <button type="button" className="fc-btn fc-btn--secondary" onClick={openOnboarding}>{copy.otherAi}</button>
    </div>
  );
}
