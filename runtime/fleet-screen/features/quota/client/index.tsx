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
  // 데스크톱 사이드바 바닥(앱 메뉴 위)에 떠 있는 요약 — 사령관 목록이 그 뒤로 흐르고, 누르면 위로 사용 한도 팝업을 연다.
  sidebarFooterEntries: [{ id: "summary", render: ({ popoverAnchorRef }) => <QuotaToolbarSummary layout="desktop" placement="sidebar" popoverAnchorRef={popoverAnchorRef} /> }],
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
