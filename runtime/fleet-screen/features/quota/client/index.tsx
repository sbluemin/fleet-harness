import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientSettingsCapability } from "../../settings/shared/client-ports.js";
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
  // 폰의 「설정 › 사용량」 — 데스크톱에는 서지 않는다(mobile.only).
  settingsSections: [quotaSettingsSection],
  // 사령관·지휘관(목표) 대화의 입력창 위 한 줄 오른쪽 끝 요약(링) — 위로 사용 한도 팝업을 연다. 사이드바에는 서지 않는다.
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
