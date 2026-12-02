import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientSettingsCapability } from "@fleet-console/protocol/features/settings/shared/client-ports";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";

import { quotaSettingsSection } from "./mobile-settings.js";
import { disposeLogins } from "./provider-login.js";
import { connectQuotaSummaryApi } from "./summary-store.js";
import { connectQuotaToolbarSetting } from "./toolbar-setting.js";
import { QUOTA_PLUGIN_ID } from "./section-id.js";
import { QuotaSignInHost } from "./sign-in-host.js";
import { QuotaToolbarSummary } from "./toolbar-summary.js";
import "./quota.css";

interface QuotaClientDeps {
  readonly api: ClientApiCapability;
  readonly settings: ClientSettingsCapability;
}

export const quotaClient: ClientFeatureDescriptor = {
  id: QUOTA_PLUGIN_ID,
  // 사령관·목표 그룹 대화의 컴포저 오른쪽 위 요약 — 위로 상세 팝업을 연다.
  // 폰의 「설정 › 사용량」 — 데스크톱에는 서지 않는다(mobile.only).
  settingsSections: [quotaSettingsSection],
  composerTopEntries: [{ id: "summary", render: (context) => <QuotaToolbarSummary {...context} /> }],
  persistentComponents: [{ id: "sign-in", render: () => <QuotaSignInHost /> }],

};

export function installQuotaClient(context: QuotaClientDeps): () => void {
    const offApi = connectQuotaSummaryApi(context.api);
    const offSetting = connectQuotaToolbarSetting(context.settings);
    return () => {
      offApi();
      offSetting();
      disposeLogins();
    };

}
