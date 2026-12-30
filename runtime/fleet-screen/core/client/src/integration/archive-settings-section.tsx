import { useMemo, useSyncExternalStore } from "react";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { ArchiveContent, type ArchiveContentDeps } from "../../../../features/objectives/client/archive/archive-sheet.js";
import { useT } from "../i18n/index.js";
import { getFleetMachines, subscribeFleet } from "../runtime/fleet.js";
import { memoize } from "./fleet-machines.js";

function subscribeLists(listener: () => void): () => void {
  const offs = [subscribeCommodoreList(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

/** 사령관 기능의 목록을 보관함의 표시 전용 포트에 연결한다. 함대의 모든 머신의 사령관을 머신 순서로 싣는다. */
export default function ArchiveSettingsSection() {
  const t = useT();
  const read = useMemo(() => {
    const build = memoize((): ArchiveContentDeps => ({
      commodores: getFleetMachines().flatMap((server) => readCommodoreList(server)).map((owner) => ({
        commodoreId: owner.commodoreId,
        label: commodoreSectionLabel(owner, t("archive.unknownCommodore", { id: owner.commodoreId.slice(0, 8) })),
        theaters: owner.theaters,
      })),
    }));
    return () => build(getFleetMachines().map((server) => readCommodoreList(server)));
  }, [t]);
  return <ArchiveContent deps={useSyncExternalStore(subscribeLists, read, read)} />;
}
