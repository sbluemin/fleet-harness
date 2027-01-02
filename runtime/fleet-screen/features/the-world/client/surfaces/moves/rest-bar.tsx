import type { ConsoleLocale } from "@fleet-console/i18n";

import { getWorldT } from "../../i18n/index.js";
import { KitButton } from "../kit/world-kit.js";
import { MoveBar, MoveLead } from "./move-bar.js";

/** 모닥불 앞에 앉아 있는 동안의 막대. 집중 시간과 함께 `the-world-seat-dock`에 쌓인다. */
export function WorldCampfireBar({ locale, onStand }: { readonly locale: ConsoleLocale | undefined; readonly onStand: () => void }) {
  const t = getWorldT(locale);
  return (
    <MoveBar label={t("theWorld.campfire.sittingBanner")} docked={false} testId="world-campfire-bar">
      <MoveLead icon="fire">{t("theWorld.campfire.sittingBanner")}</MoveLead>
      <i className="twk-sep" />
      <KitButton keyHint="Esc" onClick={onStand}>{t("theWorld.play2.standUp")}</KitButton>
    </MoveBar>
  );
}
