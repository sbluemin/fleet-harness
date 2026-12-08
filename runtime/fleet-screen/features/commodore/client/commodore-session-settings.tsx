import { useId, useState } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import type { Translate } from "@fleet-console/i18n";
import type { CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

import { useT as useConsoleT } from "../../../core/client/src/i18n/index.js";
import { SettingsRow, SettingsToggle } from "../../settings/client/preferences-context.js";
import { CommanderSubagentsSection, CommodoreBasePromptSection, useCommanderSubagents, useCommodoreBasePrompt } from "../../settings/client/commodore-session-settings.js";
import { setCommodoreAutoMemory } from "./commodore-state.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

type T = Translate<CommodoreMessageKey>;

/** `inline`이면 고급 옵션을 펼친 채로 선다 — 데스크톱 입력창의 작전 구역 칸 아래가 쓴다. */
export function CommodoreSessionSettings({ t, commodoreId, state, phone = false, inline = false }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly state: CommodoreState;
  readonly phone?: boolean;
  readonly inline?: boolean;
}) {
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryFailed, setMemoryFailed] = useState(false);
  const autoMemoryEnabled = state.autoMemoryEnabled !== false;
  const changeMemory = (next: boolean) => {
    setMemorySaving(true);
    setMemoryFailed(false);
    // 성공한 서버 상태만 그린다. 쓰기 실패 시 이전 선택은 그대로 남는다.
    void setCommodoreAutoMemory(commodoreId, next).catch(() => setMemoryFailed(true)).finally(() => setMemorySaving(false));
  };
  const basePrompt = useCommodoreBasePrompt(commodoreId);
  const subagents = useCommanderSubagents(commodoreId);
  const promptT = useConsoleT(phone);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const loading = basePrompt.state === "loading" || subagents.state === "loading";
  const failed = basePrompt.state === "loadFailed" || subagents.state === "loadFailed";
  const summary = loading ? promptT("sidebar.commodore.setting.loading") : failed ? t("commodore.settings.advancedLoadFailed") : t("commodore.settings.advancedSummary", {
    prompt: promptT(basePrompt.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    memory: promptT(autoMemoryEnabled ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    subagents: promptT(subagents.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
  });
  if (!commodoreId) return null;
  const options = (
    <>
      <CommodoreBasePromptSection controller={basePrompt} mobile={phone} />
      <div className="commodore-session-setting">
        <SettingsRow label={t("commodore.settings.autoMemory")} hint={t(autoMemoryEnabled ? "commodore.settings.autoMemoryOnHint" : "commodore.settings.autoMemoryOffHint")}>
          <SettingsToggle checked={autoMemoryEnabled} busy={memorySaving} ariaLabel={t("commodore.settings.autoMemoryAria")} onChange={changeMemory} />
        </SettingsRow>
        {memoryFailed ? <p className="commodore-session-setting-status is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
      </div>
      <CommanderSubagentsSection controller={subagents} mobile={phone} />
    </>
  );
  if (inline) return <div className="objectives-commodore-advanced is-inline">{options}</div>;
  return (
    <div className="objectives-commodore-advanced">
      <button type="button" className="objectives-commodore-advanced-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
        <span className="objectives-commodore-advanced-copy">
          <span className="objectives-commodore-advanced-label">{t("commodore.settings.advanced")}</span>
          {!expanded ? <span className="objectives-commodore-advanced-summary">{summary}</span> : null}
        </span>
        <ChevronGlyph direction="right" className={`objectives-commodore-advanced-chevron${expanded ? " is-open" : ""}`} />
      </button>
      <div id={bodyId} className="objectives-commodore-commander-options" hidden={!expanded}>{options}</div>
      {!expanded && (memoryFailed || basePrompt.state === "saveFailed" || subagents.state === "saveFailed") ? <p className="objectives-commodore-hint is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
    </div>
  );
}
