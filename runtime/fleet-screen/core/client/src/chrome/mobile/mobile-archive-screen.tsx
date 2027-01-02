import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useEffect, useMemo, useRef, useState } from "react";

import { restoreObjectiveCluster } from "../../../../../features/execution/client/objective-records.js";

import { ObjectiveStatusIcon } from "../../../../../features/execution/client/components/objective-status-icon.js";

import { formatRelativeTime, useConsoleLocale, useT } from "../../i18n/index.js";
import { fetchObjectiveRecords } from "../../integration/api.js";
import type { FleetRow } from "../../integration/fleet-read.js";
import { getObjectiveArchiveState, refreshObjectiveArchive, subscribeObjectiveArchive } from "../../integration/objective-archive.js";
import { getServerConsoleState, hydrateServerObjectiveRecords } from "../../integration/store.js";
import { useFleetMachines } from "../../runtime/fleet.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MachineChip } from "../components/machine-chip.js";
import { pushBackLayer } from "./mobile-back.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { useEachMachine } from "./mobile-fleet.js";
import { MobileIcon } from "./mobile-icons.js";
import {
  consumeMobileReturnDestination,
  getMobileDestination,
  setMobileDestination,
  setMobileReturnDestination,
} from "./mobile-store.js";
import { theaterFolderName, theaterLabelOf } from "../../../../../features/commodore/client/theater-owner.js";
import { showMobileToast } from "./mobile-toast.js";
import "./mobile-tools-search.css";

type ArchiveEntry = NonNullable<ReturnType<typeof getObjectiveArchiveState>["snapshot"]>["entries"][number];

/** 함대의 모든 머신에 보관한 목표. 최근에 보관한 것이 먼저다. */
export function useFleetArchive(): { readonly entries: readonly FleetRow<ArchiveEntry>[]; readonly loading: boolean } {
  const archives = useEachMachine(subscribeObjectiveArchive, getObjectiveArchiveState);
  const machines = useFleetMachines();
  useEffect(() => { for (const server of machines) void refreshObjectiveArchive(server); }, [machines]);
  return useMemo(() => ({
    entries: archives
      .flatMap(({ server, value }) => (value.snapshot?.entries ?? []).map((item) => ({ server, item })))
      .sort((left, right) => (right.item.archivedAt ?? 0) - (left.item.archivedAt ?? 0)),
    loading: archives.some(({ value }) => value.loading && value.snapshot === null),
  }), [archives]);
}

/** 복원 동작과 진행 상태 — 보관함 화면과 검색이 같은 길을 쓴다. 복원은 그 목표를 보관한 머신에서 한다. */
export function useArchiveRestore() {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef(false);
  const restore = async (id: string, server: ServerStore) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(id);
    try {
      const result = await restoreObjectiveCluster(id, undefined, server);
      hydrateServerObjectiveRecords(server, [...getServerConsoleState(server).objectiveRecords.filter((node) => node.id !== id), ...result.objectiveRecords]);
      setRestored((previous) => new Set(previous).add(id));
      showMobileToast(t("mobile.toast.restored"));
      await fetchObjectiveRecords(null, undefined, server)
        .then((records) => hydrateServerObjectiveRecords(server, records))
        .catch(() => undefined);
      await refreshObjectiveArchive(server);
    } catch {
      showMobileToast(t("mobile.archive.restoreFailed"));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  return { busy, restored, restore };
}

/** 보관한 Objective 행들 — 끝난 얼굴의 아바타, 제목, 「Theater · 언제 보관」, 복원 알약. */
export function ArchiveRows({ entries, restore, busy }: { readonly entries: readonly FleetRow<ArchiveEntry>[]; readonly restore: (id: string, server: ServerStore) => Promise<void>; readonly busy: string | null }) {
  const t = useT();
  const locale = useConsoleLocale();
  return (
    <div className="mobile-group">
      {entries.map(({ server, item: entry }) => {
        const theaterLabel = theaterLabelOf(
          entry.objectiveRecord.commodoreId,
          entry.objectiveRecord.theaterId,
          theaterFolderName(typeof entry.objectiveRecord.cwd === "string" ? entry.objectiveRecord.cwd : null),
        );
        return (
          <MachineScope key={entry.objectiveRecord.id} machine={server}>
            <div className="mobile-group-row is-two">
              <ObjectiveStatusIcon objectiveRecord={entry.objectiveRecord} status="ended" archived size={28} decorative />
              <span className="mobile-group-row-copy"><SwarmGlyph referenceId={entry.objectiveRecord.id} />{entry.objectiveRecord.title}<small>{[theaterLabel, entry.archivedAt ? t("mobile.archive.when", { time: formatRelativeTime(entry.archivedAt, locale) }) : null].filter(Boolean).join(" · ")} <MachineChip server={server} /></small></span>
              <button type="button" data-press="r1" className="mobile-pill-secondary mobile-archive-restore" disabled={busy !== null} onClick={() => void restore(entry.objectiveRecord.id, server)}>
                <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 14 4 9l5-5" />
                  <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                </svg>
                {t("mobile.archive.restore")}
              </button>
            </div>
          </MachineScope>
        );
      })}
    </div>
  );
}

/**
 * 보관함(S-40) — 함대의 모든 머신에 보관한 Objective이 한 줄씩 선다.
 * 폰에서는 복원만 한다(영구 삭제는 데스크톱). 🔍는 보관함 안 검색으로 간다.
 */
export function MobileArchiveScreen({
  embedded = false,
  onOpenSearch,
}: {
  readonly embedded?: boolean;
  readonly onOpenSearch?: () => void;
}) {
  const t = useT();
  const archive = useFleetArchive();
  const { busy, restored, restore } = useArchiveRestore();

  const handleBack = () => {
    const returnTo = consumeMobileReturnDestination();
    setMobileDestination(returnTo ?? { kind: "home" });
  };
  const backRef = useRef(handleBack);
  backRef.current = handleBack;

  useClaimMobileBar({
    variant: "centered",
    title: t("mobile.home.archive"),
    leading: embedded ? "menu" : "back",
    round: true,
    ...(embedded ? {} : { onBack: handleBack }),
    actions: [{ id: "search", icon: <MobileIcon name="search" />, label: t("mobile.archive.search"), run: () => (onOpenSearch ? onOpenSearch() : setMobileDestination({ kind: "search", scope: "archive" })) }],
  });
  useEffect(() => (embedded ? undefined : pushBackLayer(() => backRef.current())), [embedded]);
  useEffect(() => () => {
    if (embedded) return;
    const next = getMobileDestination();
    if (next.kind !== "archive" && !(next.kind === "search" && next.scope === "archive")) setMobileReturnDestination(null);
  }, [embedded]);

  const entries = archive.entries.filter(({ item }) => !restored.has(item.objectiveRecord.id));
  return (
    <section className="mobile-archive-screen is-glass-list">
      {entries.length === 0 ? <p className="mobile-attention-empty">{archive.loading ? t("common.loading") : t("mobile.archive.empty")}</p> : <ArchiveRows entries={entries} restore={restore} busy={busy} />}
      <p className="mobile-secnote">{t("mobile.archive.note")}</p>
    </section>
  );
}
