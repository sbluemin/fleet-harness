import { useT } from "../../../core/client/src/i18n/index.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { updateDetail } from "../../../core/client/src/chrome/components/console-update-action.js";
import { useConsoleProfile } from "../../../core/client/src/runtime/console-profile.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getServerUpdateStore } from "./update-progress-store.js";

/** 실패는 대상의 버전 행·말풍선·관리 화면에 남긴다. 닫아도 작업 감시는 계속한다. */
export function UpdateCurtain({ store }: { store: ServerStore }) {
  const t = useT();
  const mobile = useViewMode().effective === "mobile";
  const profile = useConsoleProfile(store);
  const { update } = profile;
  if (!update.watching || update.preparing || update.minimized || profile.status === "closed"
    || profile.status === "incompatible" || profile.status === "unauthorized") return null;
  return <div className={mobile ? "mobile-update-screen" : "update-curtain"} role="status">
    <div className="update-curtain-plate">
      <strong className="update-curtain-step">{profile.title}</strong>
      <p className="update-curtain-sub">Console v{update.targetVersion} · {updateDetail(profile, t)}</p>
      <div className="update-recovery-actions">
        <button type="button" className="update-recovery-leave" onClick={getServerUpdateStore(store).dismiss}>{t("chrome.update.leaveCurtain")}</button>
      </div>
    </div>
  </div>;
}
