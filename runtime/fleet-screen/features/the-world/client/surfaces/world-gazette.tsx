import { memo } from "react";

import { getWorldT } from "../i18n/index.js";
import { WorldGazettePage, type WorldGazettePageProps } from "./fleet/gazette-page.js";
import { KitWindow } from "./kit/world-kit.js";

/** 함대 창이 들어오면 사라지는 껍데기. */
export const WorldGazette = memo(function WorldGazette({ open = true, ...props }: WorldGazettePageProps & { readonly open?: boolean | undefined }) {
  const t = getWorldT(props.locale);
  const title = t("theWorld.gazette.title");
  if (!open) return null;
  return (
    <KitWindow title={title} sections={[{ id: "gazette", icon: "gazette", label: title, hue: 352 }]} current="gazette" onSelect={() => {}} onClose={props.onClose} closeLabel={t("theWorld.panel.closeAria")}>
      <WorldGazettePage {...props} />
    </KitWindow>
  );
});
