import type { ConsoleLocale } from "@fleet-console/i18n";

import { AdmiralAvatar } from "../../../../admiral/client/admiral-avatar.js";
import { getWorldT } from "../../i18n/index.js";
import { useWorldStore } from "../../world-store.js";
import { KitButton } from "../kit/world-kit.js";

/** 사령관이 아직 없는 월드의 첫 안내. */
export function WorldWelcome({ locale, onCreate }: { readonly locale: ConsoleLocale | undefined; readonly onCreate: () => void }) {
  const t = getWorldT(locale);
  const { hat, tone, cape } = useWorldStore().admiralStyle;
  return (
    <section className="twk twk-pop twk-in twk-hud-welcome" aria-label={t("theWorld.emptyWorld.title")} onPointerDown={(e) => e.stopPropagation()}>
      <AdmiralAvatar state="idle" attentionTone="warn" hat={hat} tone={tone} cape={cape} size={72} decorative />
      <h3>{t("theWorld.emptyWorld.title")}</h3>
      <p className="twk-sub">{t("theWorld.emptyWorld.desc")}</p>
      <KitButton tone="pri" size="lg" icon="recruit" onClick={onCreate}>{t("theWorld.emptyWorld.cta")}</KitButton>
    </section>
  );
}
