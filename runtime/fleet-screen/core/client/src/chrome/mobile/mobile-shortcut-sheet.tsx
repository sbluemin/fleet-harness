import { getViewedCommodoreId, getViewedTheaterId } from "../../integration/viewed-theater.js";
import type { ReactNode } from "react";

import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import { useConsoleLocale, useT } from "../../i18n/index.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { useMobileAttentionRows } from "./mobile-attention.js";
import { featuredDestinationBinding, isChipDestination, mobileHomeCommodoreId, renderEntryIcon, useMobileDestinationBindings, useMobileDestinationTrailing } from "./mobile-destinations.js";
import { MobileIcon, type MobileIconName } from "./mobile-icons.js";
import { MobileSheet } from "./mobile-sheet.js";
import { useFleets } from "../../runtime/fleets.js";
import { useOptionalScreenSlots } from "../../runtime/screen-context.js";
import { LinkIcon } from "../../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { KeyedAvatar, useAvatarClaims } from "../../../../../features/commodore/client/avatars/avatars.js";
import { openTaskforce } from "../../../../../features/commodore/client/taskforce/nav.js";
import { TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce-stack.js";
import { useMobileTaskforces } from "../../../../../features/commodore/client/taskforce/mobile-taskforces.js";
import { openCommodoreMobile } from "../../../../../features/commodore/client/commodore-state.js";
import { AdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { getAdmiralT } from "../../../../../features/admiral/client/i18n.js";
import { useAdmiralSettled } from "../../../../../features/admiral/client/admiral-state.js";
import { openMobileSettings } from "./mobile-settings-page.js";
import { runAfterSheetRelease, openMobilePluginDestination, pushMobileSheet, setMobileDestination, setMobileListTheater, setMobileReturnDestination } from "./mobile-store.js";
import { closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { commodoreSectionLabel, readMobileCommodoreId, selectMobileCommodore, useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";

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

interface ShortcutRow {
  readonly key: string;
  readonly icon: { readonly name: MobileIconName } | { readonly node: ReactNode };
  readonly label: string;
  /** 플러그인이 올린 오른쪽 값(상태 낱말) — 있으면 건수 자리를 이것이 쓴다. */
  readonly trailing?: { readonly text: string; readonly tone?: string } | null;
  readonly count: number;
  readonly run: () => void;
}

function openDrawerCommodore(commodore: ConsoleCommodoreSummary): void {
  setMobileReturnDestination(null);
  selectMobileCommodore(commodore.commodoreId);
  const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
  setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null);
  openCommodoreMobile("log", commodore.commodoreId);
}

/** 왼쪽 탐색 서랍은 실제 사령관 명부와 현재 사용 가능한 목적지를 쓴다. 시트 호스트가 초점과 뒤로를 소유한다. */
export function MobileShortcutSheet({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const locale = useConsoleLocale();
  const admiralT = getAdmiralT(locale === "ko" ? "ko" : "en");
  const admiralSnap = useAdmiralSettled();
  const attention = useMobileAttentionRows();
  const commodores = useCommodoreList();
  const taskforces = useMobileTaskforces();
  useAvatarClaims();
  const bindings = useRailEntries();
  const shown = useMobileDestinationBindings(bindings, mobileHomeCommodoreId());
  const trailing = useMobileDestinationTrailing(bindings, mobileHomeCommodoreId());

  const featured = featuredDestinationBinding(shown);
  const rows: ShortcutRow[] = shown.filter((binding) => binding !== featured && isChipDestination(binding)).map((binding): ShortcutRow => ({
    key: binding.entry.id,
    icon: { node: renderEntryIcon(binding.entry.mobile?.icon ?? binding.entry.icon) },
    label: resolveLocalizedText(binding.entry.mobile?.destination?.label ?? binding.entry.title, locale),
    trailing: trailing.get(binding.entry.id) ?? null,
    count: attention.filter((row) => row.kind === "plugin" && row.entryId === binding.entry.id).length,
    run: () => openMobilePluginDestination(binding.entry.id, getViewedTheaterId(), getViewedCommodoreId()),
  }));
  rows.push({ key: "archive", icon: { name: "archive" }, label: t("mobile.home.archive"), count: 0, run: () => setMobileDestination({ kind: "archive" }) });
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
        {commodores.map((item) => <button type="button" className="mobile-drawer-commodore" key={item.commodoreId} onClick={() => runAfterSheetRelease(() => openDrawerCommodore(item))}><KeyedAvatar avatarKey={commodoreAvatarKey(item.commodoreId)} role="commodore" state="idle" size={26} label="" decorative /><span>{commodoreSectionLabel(item, t("sidebar.commodore.fallback"))}</span></button>)}
      </section>}
      <h2>{t("mobile.list.shortcutsAria")}</h2>
      {rows.map((row) => (
        <button type="button" key={row.key} className="mobile-sheet-row" onClick={() => runAfterSheetRelease(row.run)}>
          <span className="mobile-sheet-row-glyph" aria-hidden="true">{"name" in row.icon ? <MobileIcon name={row.icon.name} /> : row.icon.node}</span>
          <span className="mobile-sheet-row-copy"><strong>{row.label}</strong></span>
          {row.trailing ? (
            <span className={`mobile-conv-chip-state${row.trailing.tone ? ` is-${row.trailing.tone}` : ""}`}>{row.trailing.text}</span>
          ) : row.count > 0 ? <span className="mobile-conv-chip-count">{row.count}</span> : null}
        </button>
      ))}
      {canConnectFleet ? (
        <button type="button" className="mobile-sheet-row" onClick={() => pushMobileSheet({ kind: "connect-fleet" })}>
          <span className="mobile-sheet-row-glyph" aria-hidden="true"><LinkIcon /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("fleet.connect")}</strong></span>
        </button>
      ) : null}
    </MobileSheet>
  );
}
