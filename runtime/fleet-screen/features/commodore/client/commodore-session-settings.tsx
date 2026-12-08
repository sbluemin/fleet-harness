import { useId, useState } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import type { Translate } from "@fleet-console/i18n";
import type { CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

import { useT as useConsoleT } from "../../../core/client/src/i18n/index.js";
import { SettingsRow, SettingsToggle } from "../../settings/client/preferences-context.js";
import { CommanderSubagentsSection, CommodoreBasePromptSection, useCommanderSubagents, useCommodoreBasePrompt, type CommodoreToggleController } from "../../settings/client/commodore-session-settings.js";
import { setCommodoreAutoMemory } from "./commodore-state.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

type T = Translate<CommodoreMessageKey>;

/** 고급 옵션의 서버 설정 둘(시스템 지침·지휘관 서브에이전트) — 데스크톱 설정 카드는 머리 요약과 본문이 같은 값을 보도록 한 번만 읽는다. */
export function useCommodoreAdvancedToggles(commodoreId: string): { readonly basePrompt: CommodoreToggleController; readonly subagents: CommodoreToggleController } {
  return { basePrompt: useCommodoreBasePrompt(commodoreId), subagents: useCommanderSubagents(commodoreId) };
}

/** 켜 둔 고급 옵션 수 — 아직 읽지 못한 값은 세지 않는다. */
export function countCommodoreAdvancedOn(state: CommodoreState, toggles: ReturnType<typeof useCommodoreAdvancedToggles>): number {
  return [toggles.basePrompt.value === true, state.autoMemoryEnabled !== false, toggles.subagents.value === true].filter(Boolean).length;
}

/** 접힌 고급 옵션 묶음 — 사령관 시트·폰 설정이 쓴다. 데스크톱 설정 카드는 `CommodoreAdvancedOptions`로 펼친 채 싣는다. */
export function CommodoreSessionSettings({ t, commodoreId, state, phone = false }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly state: CommodoreState;
  readonly phone?: boolean;
}) {
  const toggles = useCommodoreAdvancedToggles(commodoreId);
  const { basePrompt, subagents } = toggles;
  const promptT = useConsoleT(phone);
  const [expanded, setExpanded] = useState(false);
  const [memoryFailed, setMemoryFailed] = useState(false);
  const bodyId = useId();
  const autoMemoryEnabled = state.autoMemoryEnabled !== false;
  const loading = basePrompt.state === "loading" || subagents.state === "loading";
  const failed = basePrompt.state === "loadFailed" || subagents.state === "loadFailed";
  const summary = loading ? promptT("sidebar.commodore.setting.loading") : failed ? t("commodore.settings.advancedLoadFailed") : t("commodore.settings.advancedSummary", {
    prompt: promptT(basePrompt.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    memory: promptT(autoMemoryEnabled ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    subagents: promptT(subagents.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
  });
  if (!commodoreId) return null;
  return (
    <div className="objectives-commodore-advanced">
      <button type="button" className="objectives-commodore-advanced-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
        <span className="objectives-commodore-advanced-copy">
          <span className="objectives-commodore-advanced-label">{t("commodore.settings.advanced")}</span>
          {!expanded ? <span className="objectives-commodore-advanced-summary">{summary}</span> : null}
        </span>
        <ChevronGlyph direction="right" className={`objectives-commodore-advanced-chevron${expanded ? " is-open" : ""}`} />
      </button>
      <div id={bodyId} className="objectives-commodore-commander-options" hidden={!expanded}>
        <AdvancedOptionRows t={t} commodoreId={commodoreId} state={state} phone={phone} toggles={toggles} onMemoryFailed={setMemoryFailed} />
      </div>
      {!expanded && (memoryFailed || basePrompt.state === "saveFailed" || subagents.state === "saveFailed") ? <p className="objectives-commodore-hint is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
    </div>
  );
}

/** 펼친 고급 옵션 — 데스크톱 설정 카드의 「고급」 칸. 값은 카드가 읽은 `toggles`를 함께 쓴다. */
export function CommodoreAdvancedOptions({ t, commodoreId, state, toggles }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly state: CommodoreState;
  readonly toggles: ReturnType<typeof useCommodoreAdvancedToggles>;
}) {
  if (!commodoreId) return null;
  return <div className="objectives-commodore-advanced is-inline"><AdvancedOptionRows t={t} commodoreId={commodoreId} state={state} phone={false} toggles={toggles} /></div>;
}

function AdvancedOptionRows({ t, commodoreId, state, phone, toggles, onMemoryFailed }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly state: CommodoreState;
  readonly phone: boolean;
  readonly toggles: ReturnType<typeof useCommodoreAdvancedToggles>;
  readonly onMemoryFailed?: (failed: boolean) => void;
}) {
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryFailed, setMemoryFailed] = useState(false);
  const promptT = useConsoleT(phone);
  const autoMemoryEnabled = state.autoMemoryEnabled !== false;
  const markFailed = (failed: boolean) => { setMemoryFailed(failed); onMemoryFailed?.(failed); };
  const changeMemory = (next: boolean) => {
    setMemorySaving(true);
    markFailed(false);
    // 성공한 서버 상태만 그린다. 쓰기 실패 시 이전 선택은 그대로 남는다.
    void setCommodoreAutoMemory(commodoreId, next).catch(() => markFailed(true)).finally(() => setMemorySaving(false));
  };
  return (
    <>
      <CommodoreBasePromptSection controller={toggles.basePrompt} mobile={phone} />
      <div className="commodore-session-setting">
        <SettingsRow label={t("commodore.settings.autoMemory")} hint={t(autoMemoryEnabled ? "commodore.settings.autoMemoryOnHint" : "commodore.settings.autoMemoryOffHint")}>
          <SettingsToggle checked={autoMemoryEnabled} busy={memorySaving} ariaLabel={t("commodore.settings.autoMemoryAria")} onChange={changeMemory} />
        </SettingsRow>
        {memoryFailed ? <p className="commodore-session-setting-status is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
      </div>
      <CommanderSubagentsSection controller={toggles.subagents} mobile={phone} />
    </>
  );
}
