import { memo } from "react";

import { getWorldT } from "../i18n/index.js";
import { WorldMailPage, type WorldMailPageProps } from "./fleet/mail-page.js";
import { KitWindow } from "./kit/world-kit.js";

/** 함대 창이 들어오면 사라지는 껍데기. */
export const WorldMailbox = memo(function WorldMailbox({ open, ...props }: WorldMailPageProps & { readonly open: boolean }) {
  const t = getWorldT(props.locale);
  const title = t("theWorld.mailbox.title");
  if (!open) return null;
  return (
    <KitWindow title={title} sections={[{ id: "mail", icon: "mail", label: title, hue: 235 }]} current="mail" onSelect={() => {}} onClose={props.onClose} closeLabel={t("theWorld.panel.closeAria")} escape="blur-editable">
      <WorldMailPage {...props} />
    </KitWindow>
  );
});
