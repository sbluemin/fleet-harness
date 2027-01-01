import { useT } from "../../../core/client/src/i18n/index.js";
import { updateDetail, updateTitle } from "../../../core/client/src/chrome/components/console-update-action.js";
import { useConsoleProfile } from "../../../core/client/src/runtime/console-profile.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getServerUpdateStore } from "./update-progress-store.js";

/** 함대의 대표가 업데이트되는 동안만 화면을 덮는다. 다른 머신의 진행과 실패는 업데이트 알림과 머신 관리가 말한다. */
export function UpdateCurtain({ store }: { store: ServerStore }) {
  const t = useT();
  const profile = useConsoleProfile(store);
  const { update } = profile;
  if (!update.watching || update.preparing || update.minimized || profile.status === "closed"
    || profile.status === "incompatible" || profile.status === "unauthorized") return null;
  const detail = [profile.machine, updateDetail(profile, t)].filter(Boolean).join(" · ");
  return <div className="update-curtain" role="status">
    <div className="update-curtain-plate">
      <strong className="update-curtain-step">{updateTitle(profile)}</strong>
      {detail ? <p className="update-curtain-sub">{detail}</p> : null}
      <div className="update-recovery-actions">
        <button type="button" className="update-recovery-leave" onClick={getServerUpdateStore(store).dismiss}>{t("chrome.update.leaveCurtain")}</button>
      </div>
    </div>
  </div>;
}
