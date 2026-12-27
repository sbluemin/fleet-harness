import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useEffect, useRef, useState } from "react";

import { restoreObjectiveCluster } from "../../../../../features/execution/client/objective-records.js";

import { ObjectiveStatusIcon } from "../../../../../features/execution/client/components/objective-status-icon.js";

import { formatRelativeTime, useConsoleLocale, useT } from "../../i18n/index.js";
import { fetchObjectiveRecords } from "../../integration/api.js";
import { refreshObjectiveArchive, useObjectiveArchive } from "../../integration/objective-archive.js";
import { getServerConsoleState, getState, hydrateObjectiveRecords, hydrateServerObjectiveRecords } from "../../integration/store.js";
import type { ConsoleState } from "../../integration/types.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import { pushBackLayer } from "./mobile-back.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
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

/**
 * 보관함(S-40) — 보관한 Objective이 한 줄씩 선다: 끝난 얼굴의 아바타, 제목, 「Theater · 언제 보관」, 복원 알약.
 * 폰에서는 복원만 한다(영구 삭제는 데스크톱). 🔍는 보관함 안 검색으로 간다.
 */
/** 복원 동작과 진행 상태 — 보관함 화면과 보관함 안 검색이 같은 길을 쓴다. */
export function useArchiveRestore() {
  const t = useT();
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  const [busy, setBusy] = useState<string | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef(false);
  const restore = async (id: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(id);
    const originServer = activeServerRef.current;
    try {
      const result = await restoreObjectiveCluster(id);
      if (originServer) {
        hydrateServerObjectiveRecords(originServer, [...getServerConsoleState(originServer).objectiveRecords.filter((node) => node.id !== id), ...result.objectiveRecords]);
      } else {
        hydrateObjectiveRecords([...getState().objectiveRecords.filter((node) => node.id !== id), ...result.objectiveRecords]);
      }
      if (!originServer || activeServerRef.current === originServer) {
        setRestored((previous) => new Set(previous).add(id));
        showMobileToast(t("mobile.toast.restored"));
      }
      await fetchObjectiveRecords(null, undefined, originServer)
        .then((records) => {
          if (originServer) hydrateServerObjectiveRecords(originServer, records);
          else hydrateObjectiveRecords(records);
        })
        .catch(() => undefined);
      if (!originServer || activeServerRef.current === originServer) {
        await refreshObjectiveArchive();
      }
    } catch {
      if (!originServer || activeServerRef.current === originServer) {
        showMobileToast(t("mobile.archive.restoreFailed"));
      }
    } finally {
      if (!originServer || activeServerRef.current === originServer) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  };
  return { busy, restored, restore };
}

type ArchiveEntries = NonNullable<ReturnType<typeof useObjectiveArchive>["snapshot"]>["entries"];

/** 보관한 Objective 행들 — 끝난 얼굴의 아바타, 제목, 「Theater · 언제 보관」, 복원 알약. */
export function ArchiveRows({ entries, state: _state, restore, busy }: { readonly entries: ArchiveEntries; readonly state: ConsoleState; readonly restore: (id: string) => Promise<void>; readonly busy: string | null }) {
  const t = useT();
  const locale = useConsoleLocale();
  return (
    <div className="mobile-group">
      {entries.map((entry) => {
        const theaterLabel = theaterLabelOf(
          entry.objectiveRecord.commodoreId,
          entry.objectiveRecord.theaterId,
          theaterFolderName(typeof entry.objectiveRecord.cwd === "string" ? entry.objectiveRecord.cwd : null),
        );
        return (
          <div className="mobile-group-row is-two" key={entry.objectiveRecord.id}>
            <ObjectiveStatusIcon objectiveRecord={entry.objectiveRecord} status="ended" archived size={28} decorative />
            <span className="mobile-group-row-copy"><SwarmGlyph referenceId={entry.objectiveRecord.id} />{entry.objectiveRecord.title}<small>{[theaterLabel, entry.archivedAt ? t("mobile.archive.when", { time: formatRelativeTime(entry.archivedAt, locale) }) : null].filter(Boolean).join(" · ")}</small></span>
            <button type="button" data-press="r1" className="mobile-pill-secondary mobile-archive-restore" disabled={busy !== null} onClick={() => void restore(entry.objectiveRecord.id)}>
              <MobileIcon name="copy" size={16} />{t("mobile.archive.restore")}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function MobileArchiveScreen({
  state,
  embedded = false,
  onOpenSearch,
}: {
  readonly state: ConsoleState;
  readonly embedded?: boolean;
  readonly onOpenSearch?: () => void;
}) {
  const t = useT();
  const archive = useObjectiveArchive();
  const { busy, restored, restore } = useArchiveRestore();
  useEffect(() => { void refreshObjectiveArchive(); }, []);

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

  const entries = (archive.snapshot?.entries ?? []).filter((entry) => !restored.has(entry.objectiveRecord.id));
  return (
    <section className="mobile-archive-screen is-glass-list">
      {entries.length === 0 ? <p className="mobile-attention-empty">{archive.loading ? t("common.loading") : t("mobile.archive.empty")}</p> : <ArchiveRows entries={entries} state={state} restore={restore} busy={busy} />}
      <p className="mobile-secnote">{t("mobile.archive.note")}</p>
    </section>
  );
}
