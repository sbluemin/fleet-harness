import { useEffect, useRef, useState } from "react";

import { useAllObjectiveUseRequests, type ObjectiveUseRequest } from "../../../../../features/computer-use/client/computer-screen-share.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { ObjectiveStatusIcon } from "../../../../../features/execution/client/components/objective-status-icon.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../../../../features/execution/client/objective-activity.js";
import { getIdleArrivalIds } from "../../../../../features/execution/client/objective-marks.js";
import { useT } from "../../i18n/index.js";
import { getServerConsoleState, machineOfObjective } from "../../integration/store.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { formatRemaining } from "./mobile-attention.js";
import { MachineChip } from "../components/machine-chip.js";
import { readMobileObjectiveId } from "./mobile-objective-url.js";
import { isMobileReducedMotion, MOBILE_MOTION_MS } from "./mobile-motion.js";
import "./mobile-overlay-motion.css";

const SHOW_MS = 6000;

/**
 * 위에서 내려오는 알림(S-32) — 지금 보고 있지 않은 Objective에 허용 요청이 새로 오면 6초 동안 선다.
 * 접힌 뒤에도 홈 맨 위 「확인 필요」 묶음에 남는다. 그 Objective을 보고 있으면 띄우지 않는다.
 */
export function MobileRequestBanner({ atConversation }: {
  /** 지금 화면이 대화 자리인가. 열린 Objective은 주소가 든다. */
  readonly atConversation: boolean;
}) {
  const t = useT();
  const requests = useAllObjectiveUseRequests();
  const seenRef = useRef<ReadonlySet<string> | null>(null);
  const [shown, setShown] = useState<ObjectiveUseRequest | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const ids = new Set(requests.map((request) => request.id));
    const previous = seenRef.current;
    seenRef.current = ids;
    // 처음 읽은 스냅샷에 이미 있던 요청은 새로 온 것이 아니다.
    if (previous === null) return;
    const viewing = atConversation ? readMobileObjectiveId() : null;
    const fresh = requests.filter((request) => request.capability === "computer" && !previous.has(request.id) && request.objectiveId !== viewing);
    const latest = fresh.at(-1);
    if (latest) { setShown(latest); setLeaving(false); }
  }, [atConversation, requests]);

  useEffect(() => {
    if (!shown) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const fold = window.setTimeout(() => setLeaving(true), SHOW_MS);
    const leaveMs = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : 200;
    const gone = window.setTimeout(() => setShown(null), SHOW_MS + leaveMs);
    return () => { window.clearInterval(tick); window.clearTimeout(fold); window.clearTimeout(gone); };
  }, [shown]);

  // 그 Objective을 열면 알림은 할 일이 끝났다.
  useEffect(() => {
    if (!shown || !atConversation) return;
    const dismiss = () => { if (readMobileObjectiveId() === shown.objectiveId) setShown(null); };
    dismiss();
    window.addEventListener("popstate", dismiss);
    return () => window.removeEventListener("popstate", dismiss);
  }, [atConversation, shown]);

  if (!shown) return null;
  const server = machineOfObjective(shown.objectiveId);
  const state = getServerConsoleState(server);
  const objectiveRecord = state.objectiveRecords.find((item) => item.id === shown.objectiveId);
  const title = objectiveRecord?.title ?? "";
  const kind = t("mobile.banner.computer", { time: formatRemaining(shown.expiresAt - now) });
  return (
    <div className={`mobile-request-banner${leaving ? " is-leaving" : ""}`} data-motion="banner" role="status" aria-live="polite">
      {objectiveRecord ? <MachineScope machine={server}><ObjectiveStatusIcon objectiveRecord={objectiveRecord} status={resolveObjectiveMarkVisual({ activity: resolveObjectiveActivity(objectiveRecord, state.objectiveRecordRuntime), objectiveId: objectiveRecord.id, idleArrivalIds: getIdleArrivalIds(server) })} size={28} decorative /></MachineScope> : null}
      <span className="mobile-request-banner-copy">
        <span>{t("mobile.banner.title", { title })}</span>
        <small>{kind}<MachineChip server={server} /></small>
      </span>
      <button type="button" onClick={() => { setShown(null); openApprovalList(); }}>{t("mobile.banner.open")}</button>
    </div>
  );
}
