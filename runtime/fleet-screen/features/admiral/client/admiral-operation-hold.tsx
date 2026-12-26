import { useState } from "react";
import type { AdmiralTask } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { ADMIRAL_CONNECTION_CHANGED, advanceAdmiralOperation } from "./admiral-state.js";
import { formatAdmiralAttentionReason, getAdmiralT, type AdmiralLanguage } from "./i18n.js";

interface AdmiralOperationHoldProps {
  readonly task: AdmiralTask;
  readonly language: AdmiralLanguage;
  /** 다른 곳에서 먼저 풀린 멈춤 — 이 칸은 곧 걷히므로 부르는 표면이 말한다. */
  readonly onEnded?: () => void;
}

/** 다음 진 보내기 — 작전 패널의 행과 승인 목록이 같은 요청과 오류 문구를 쓴다. */
export function useAdmiralOperationAdvance({ task, language, onEnded }: AdmiralOperationHoldProps) {
  const t = getAdmiralT(language);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const advance = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await advanceAdmiralOperation(task.id);
    setBusy(false);
    if (res.ok || res.error === ADMIRAL_CONNECTION_CHANGED) return;
    const ended = res.error === "operation_not_held" || res.error === "unknown_task";
    if (ended && onEnded) onEnded();
    else setError(t(ended ? "admiral.rail.holdNotHeld" : "admiral.rail.holdAdvanceFailed"));
  };
  return { busy, error, advance };
}

/** 앞 진이 막혀 멈춘 작전 — 사람이 다음 진을 보낸다. 승인 목록이 쓴다. */
export function AdmiralOperationHold(props: AdmiralOperationHoldProps) {
  const { task, language } = props;
  const t = getAdmiralT(language);
  const { busy, error, advance } = useAdmiralOperationAdvance(props);
  if (!task.hold) return null;
  return (
    <div className="admiral-operation-hold" data-testid="admiral-operation-hold">
      <div className="admiral-operation-hold-copy">
        <strong>{t("admiral.rail.holdTitle")}</strong>
        <p>{formatAdmiralAttentionReason(task.hold.reason, language) ?? task.hold.reason}</p>
        {error ? <p className="admiral-operation-hold-error" role="alert">{error}</p> : null}
      </div>
      <button
        type="button"
        className="admiral-operation-advance-btn"
        data-testid={`admiral-advance-btn-${task.id}`}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => void advance()}
      >
        {t("admiral.rail.holdAdvance")}
      </button>
    </div>
  );
}
