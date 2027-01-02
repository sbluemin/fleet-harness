

import { useConsoleLocale, useT } from "../../i18n/index.js";
import { MobileIcon } from "./mobile-icons.js";
import { setCommodoreMobileTab } from "../../../../../features/commodore/client/commodore-state.js";
import { MachineChip } from "../components/machine-chip.js";
import { openMobileHomeCommodore } from "./mobile-consoles.js";
import { useMobileRoster } from "./mobile-roster.js";
import { MobileSheet } from "./mobile-sheet.js";
import { useFleets } from "../../runtime/fleets.js";
import { useOptionalScreenSlots } from "../../runtime/screen-context.js";
import { LinkIcon } from "../../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { KeyedAvatar } from "../../../../../features/commodore/client/avatars/avatars.js";
import { openTaskforce } from "../../../../../features/commodore/client/taskforce/nav.js";
import { TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce-stack.js";
import { AdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { getAdmiralT } from "../../../../../features/admiral/client/i18n.js";
import { useAdmiralSettled } from "../../../../../features/admiral/client/admiral-state.js";
import { openMobileSettings } from "./mobile-settings-page.js";
import { runAfterSheetRelease, openMobilePluginDestination, pushMobileSheet, setMobileDestination, setMobileReturnDestination } from "./mobile-store.js";
import { closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { commodoreSectionLabel, readMobileCommodoreId } from "../../../../../features/commodore/client/commodore-list.js";

export function openMobileDrawer(): void {
  pushMobileSheet({ kind: "drawer" });
}

function openDrawerAdmiral(): void {
  setMobileReturnDestination(null);
  if (readMobileObjectiveId() !== null) closeMobileObjective(false);
  setMobileDestination({ kind: "admiral" });
}

export function openMobileConversation(): void {
  const commodoreId = readMobileCommodoreId();
  if (readMobileObjectiveId() !== null) setMobileDestination({ kind: "home" });
  else if (commodoreId !== null) openMobilePluginDestination("commodore", null, commodoreId);
  else openDrawerAdmiral();
}

export function openMobileHome(): void {
  setMobileReturnDestination(null);
  if (readMobileObjectiveId() !== null) closeMobileObjective(false);
  setMobileDestination({ kind: "home" });
}

/** 왼쪽 탐색 서랍은 실제 사령관 명부와 현재 사용 가능한 목적지를 쓴다. 시트 호스트가 초점과 뒤로를 소유한다. */
export function MobileShortcutSheet({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const locale = useConsoleLocale();
  const admiralT = getAdmiralT(locale === "ko" ? "ko" : "en");
  const admiralSnap = useAdmiralSettled();
  // 데스크톱 사이드바와 같은 순서로, 함대의 모든 사령관을 보인다.
  const { faces } = useMobileRoster();
  const commodores = faces.filter((face) => face.kind === "commodore");
  const taskforces = faces.flatMap((face) => face.kind === "taskforce" ? [face.taskforce] : []);
  // 함대가 둘 이상이면 이름 단추의 시트에 있다.
  const { fleets } = useFleets();
  const slots = useOptionalScreenSlots();
  const canConnectFleet = fleets.length < 2 && !!slots?.connections.manage;
  return (
    <MobileSheet direction="left" className="mobile-glass-drawer" ariaLabel={t("mobile.list.shortcutsAria")} onClose={onClose} focusInputOnTouch={false}
      footer={<>
        <button type="button" className="mobile-drawer-create" onClick={() => pushMobileSheet({ kind: "create" })}><MobileIcon name="pencil" />{t("mobile.list.create")}</button>
        <button type="button" aria-label={t("mobile.home.search")} onClick={() => runAfterSheetRelease(() => setMobileDestination({ kind: "search" }))}><MobileIcon name="search" /></button>
        <button type="button" aria-label={t("mobile.home.settings")} onClick={() => runAfterSheetRelease(openMobileSettings)}><MobileIcon name="gear" /></button>
      </>}>
      <div className="mobile-drawer-primary">
        <button type="button" onClick={() => runAfterSheetRelease(openMobileHome)}><MobileIcon name="home" />{t("conversation.rail.origin.home")}</button>
        <button type="button" className="mobile-drawer-close" aria-label={t("mobile.sheet.close")} onClick={onClose}><MobileIcon name="x" size={18} /></button>
        <button type="button" onClick={() => runAfterSheetRelease(openMobileConversation)}><MobileIcon name="chat" />{t("mobile.nav.conversation")}</button>
        <button type="button" onClick={() => runAfterSheetRelease(() => setMobileDestination({ kind: "plugins" }))}><MobileIcon name="grid" />{t("mobile.list.more")}</button>
      </div>
      <section className="mobile-drawer-section">
        <button type="button" className="mobile-drawer-commodore" onClick={() => runAfterSheetRelease(openDrawerAdmiral)}>
          <AdmiralAvatar state={admiralSnap.state?.star.state ?? "idle"} size={26} decorative />
          <span>{admiralT("admiral.name")}</span>
        </button>
      </section>
      {taskforces.length > 0 && (
        <section className="mobile-drawer-section">
          <h2>{t("mobile.drawer.taskforces")}</h2>
          {taskforces.map((tf) => (
            <button
              key={tf.id}
              type="button"
              className="mobile-drawer-commodore"
              onClick={() => runAfterSheetRelease(() => {
                setMobileReturnDestination(null);
                openTaskforce(tf.id);
              })}
            >
              <TaskforceStack members={tf.members} size={26} />
              <span>{tf.name}</span>
            </button>
          ))}
        </section>
      )}
      {commodores.length > 0 && <section className="mobile-drawer-section"><h2>{t("mobile.search.kind.commodore")}</h2>
        {commodores.map(({ id, server, commodore }) => <button type="button" className="mobile-drawer-commodore" key={id} onClick={() => runAfterSheetRelease(() => { setCommodoreMobileTab("log"); openMobileHomeCommodore(commodore); })}><KeyedAvatar avatarKey={commodoreAvatarKey(id)} role="commodore" state="idle" size={26} label="" decorative /><span>{commodoreSectionLabel(commodore, t("sidebar.commodore.fallback"))}</span><MachineChip server={server} /></button>)}
      </section>}
      <h2>{t("mobile.list.shortcutsAria")}</h2>
      <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(() => setMobileDestination({ kind: "archive" }))}>
        <span className="mobile-sheet-row-glyph" aria-hidden="true"><MobileIcon name="archive" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.home.archive")}</strong></span>
      </button>
      {canConnectFleet ? (
        <button type="button" className="mobile-sheet-row" onClick={() => pushMobileSheet({ kind: "connect-fleet" })}>
          <span className="mobile-sheet-row-glyph" aria-hidden="true"><LinkIcon /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("fleet.connect")}</strong></span>
        </button>
      ) : null}
    </MobileSheet>
  );
}
