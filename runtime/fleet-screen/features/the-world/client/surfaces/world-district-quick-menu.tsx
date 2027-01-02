import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useLayoutEffect, useRef, useState } from "react";

import type { WorldDistrictSpec } from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";
import "./decide/district.css";
import { WorldIcon, type WorldIconName } from "./world-icons.js";

export interface WorldDistrictQuickMenuProps {
  readonly district: WorldDistrictSpec;
  readonly clientX: number;
  readonly clientY: number;
  readonly hasOperationFlag?: boolean | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onClose: () => void;
  readonly onPlantFlagAndOrder: (district: WorldDistrictSpec) => void;
  readonly onClearFlag?: (() => void) | undefined;
  readonly onInspectDistrict: (districtId: string) => void;
  readonly onOpenDialogue: (commodoreActorId: string) => void;
  readonly onOpenGoals: (commodoreActorId: string) => void;
}

const EDGE = 12;

/**
 * 구역을 오른쪽 클릭한 자리에 뜨는 메뉴. 그려진 크기를 재서 왼쪽 목록과 화면 끝 안쪽에 둔다.
 * 폴더의 실제 경로는 보이지 않는다.
 */
export const WorldDistrictQuickMenu = memo(function WorldDistrictQuickMenu({
  district,
  clientX,
  clientY,
  hasOperationFlag = false,
  locale,
  onClose,
  onPlantFlagAndOrder,
  onClearFlag,
  onInspectDistrict,
  onOpenDialogue,
  onOpenGoals,
}: WorldDistrictQuickMenuProps) {
  const t = getWorldT(locale);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState({ left: clientX, top: clientY });
  const commodoreActorId = `commodore:${district.commodoreId}`;

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const stage = menu?.closest<HTMLElement>(".the-world-root");
    if (!menu || !stage) return;
    const inset = Number.parseFloat(window.getComputedStyle(stage).getPropertyValue("--world-sidebar-inset")) || 0;
    const right = stage.clientWidth - menu.offsetWidth - EDGE;
    const bottom = stage.clientHeight - menu.offsetHeight - EDGE;
    setPlace({
      left: Math.max(EDGE, Math.min(Math.max(clientX, Math.min(inset + EDGE, right)), right)),
      top: Math.max(EDGE, Math.min(clientY, bottom)),
    });
  }, [clientX, clientY]);

  usePopupDismiss({ open: true, surfaceRef: menuRef, outsidePolicy: "topmost", onDismiss: onClose });

  const item = (icon: WorldIconName, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      className="twk-row"
      onClick={() => {
        run();
        onClose();
      }}
    >
      <WorldIcon name={icon} size={16} />
      <span className="twk-main twk-one">{label}</span>
    </button>
  );

  return (
    <div
      ref={menuRef}
      className="twk twk-pop twk-in twk-district-menu"
      role="menu"
      aria-label={t("theWorld.quickDispatch.aria", { name: district.label })}
      style={place}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="twk-cap twk-one" title={district.label}>{district.label}</div>
      {item("flag", t("theWorld.standup2.menu.order"), () => onPlantFlagAndOrder(district))}
      {hasOperationFlag && onClearFlag ? item("close", t("theWorld.standup2.menu.flagClear"), onClearFlag) : null}
      {item("inspect", t("theWorld.standup2.menu.inspect"), () => onInspectDistrict(district.id))}
      {item("chat", t("theWorld.standup2.menu.talk", { name: district.commodoreName }), () => onOpenDialogue(commodoreActorId))}
      {item("questMap", t("theWorld.standup2.menu.goals"), () => onOpenGoals(commodoreActorId))}
    </div>
  );
});
