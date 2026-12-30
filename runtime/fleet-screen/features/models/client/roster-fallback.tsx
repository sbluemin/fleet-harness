import { isRosterFallbackGroup } from "@fleet-console/protocol/features/models/shared/models";

import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { chooseMachine } from "../../../core/client/src/runtime/machine-choice.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { getModelsT } from "./i18n.js";
import { openModelsPage } from "./models-page-nav.js";

export { isRosterFallbackGroup };

/**
 * 로스터가 비어 실행이 최후 폴백(Sonnet)으로 서는 띠의 머리 — 공급자 띠 대신 그 사실과 모델 › 공급자 연결로 가는 길을 말한다.
 * 공유 선택기의 빈 로스터 문구와 같은 말을 쓴다.
 */
export function RosterFallbackNotice({ className, onOpened, onFollow }: {
  readonly className?: string;
  /** 링크로 모델 페이지를 연 뒤 — 그 위를 덮는 메뉴는 여기서 스스로 닫는다. */
  readonly onOpened?: () => void;
  /**
   * 이동 순서를 표면이 정할 때 — 폰 시트는 자기 history 항목을 먼저 걷고 닫은 뒤에 `open`을 불러야 이동한 화면이 걷히는
   * 쪽에 끼지 않는다. 주면 링크는 직접 이동하지 않고 이 함수에 맡긴다.
   */
  readonly onFollow?: (open: () => void) => void;
}) {
  const t = useT();
  const mt = getModelsT(useConsoleLocale());
  const machine = useMachine();
  // 이 목록이 온 머신의 공급자 연결을 연다.
  const openProviders = () => { chooseMachine(machine); openModelsPage("providers"); };
  return (
    <p className={["roster-fallback-note", className ?? ""].filter(Boolean).join(" ")} role="note">
      <span className="roster-fallback-badge">{t("settings.models.fallback")}</span>
      <span className="roster-fallback-copy">{t("settings.models.empty")}</span>
      <button
        type="button"
        className="roster-fallback-link"
        // 메뉴의 바깥 누름·초점 이동으로 닫히기 전에 연다.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          if (onFollow) { onFollow(openProviders); return; }
          openProviders();
          onOpened?.();
        }}
      >
        {mt("models.movedOpen")}
      </button>
    </p>
  );
}
