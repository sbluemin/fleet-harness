import type { ConsoleLocale } from "@fleet-console/i18n";
import { openModelsPage } from "../../models/client/models-page-nav.js";
import { openCommodoreTheaterSettings } from "../../commodore/client/commodore-conversation-nav.js";
import { GLOBAL_PLUGINS_STAGE_ID } from "../../commodore/client/commodore-plugins.js";
import { closeCommandBoard } from "../../workspace/client/command-board/command-board-store.js";
import { closeStageView, openStageView } from "../../workspace/client/conversation/stage-view-store.js";
import { makeItem } from "./settings-search-index.js";

export function searchDestinations(locale: ConsoleLocale, owners: readonly { commodoreId: string; alias?: string; label: string }[]) {
  const ko = locale === "ko";
  const destination = (id: string, label: string, path: string, aliases: string[], open: () => void) => ({
    ...makeItem({ id, label, path, directAliases: aliases, sectionId: "advanced" }), open,
  });
  return [
    destination("providers", ko ? "계정" : "Accounts", ko ? "모델 › 공급자 연결" : "Models › Providers",
      ["계정", "로그인", "account", "login", "provider", "공급자", "Claude", "Codex", "Antigravity", "API key"], () => openModelsPage("providers")),
    destination("plugin-catalog", ko ? "플러그인" : "Plugins", ko ? "플러그인 › 카탈로그" : "Plugins › Catalog",
      ["플러그인", "마켓플레이스", "plugins", "marketplace", "MCP"], () => openStageView(GLOBAL_PLUGINS_STAGE_ID)),
    ...owners.map(({ commodoreId, alias, label }) => destination("folders-" + commodoreId,
      ko ? "작업 폴더" : "Working folder", (alias || label) + (ko ? " › 작전 구역" : " › Theaters"),
      ["작업 폴더", "작전 구역", "폴더", "working folder", "workspace", "theater"], () => {
        // An already selected conversation can still be covered by Models, Plugins or Flow.
        closeStageView();
        closeCommandBoard();
        openCommodoreTheaterSettings(commodoreId);
      })),
  ];
}
