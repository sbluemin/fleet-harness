import type { ConsoleLocale } from "@fleet-console/i18n";
import { useCallback, useState, type ComponentProps } from "react";

import type { WorldQuestBoardData, WorldSnapshot, WorldWarRoomTab } from "../../../shared/world-types.js";
import type { TheWorldClientDeps } from "../../deps.js";
import { getWorldT } from "../../i18n/index.js";
import type { WorldStoreSnapshot } from "../../world-store.js";
import { KitWindow, type KitWindowSection } from "../kit/world-kit.js";
import { WorldQuestPage } from "./quest-page.js";
import { WorldTrophyPage } from "./trophy-page.js";
import { WorldWarPage } from "./war-page.js";

// ── 루틴·우체통·일보·기억 서고를 꽂는 자리 ──────────────────────────────
// 1) 아래 import 한 줄을 `./routine-page.js`, `./mail-page.js`, `./gazette-page.js`, `./memory-page.js`의 네 줄로 바꾼다.
// 2) `STANDALONE`을 빈 배열로 바꾸고 `legacy-pages.tsx`를 지운다.
import { WorldGazettePage, WorldMailPage, WorldMemoryPage, WorldRoutinePage } from "./legacy-pages.js";
/** 아직 제 창을 스스로 그리는 화면. 여기 있으면 함대 창 대신 그 창이 뜬다. */
const STANDALONE: readonly WorldFleetPageId[] = ["rout", "mail", "news"];
// ──────────────────────────────────────────────────────────────────

export type WorldFleetPageId = "war" | "quest" | "done" | "rout" | "mail" | "news" | "mem";

const PAGES: readonly (Pick<KitWindowSection<WorldFleetPageId>, "id" | "icon" | "hue">)[] = [
  { id: "war", icon: "warRoom", hue: 88 },
  { id: "quest", icon: "questBoard", hue: 25 },
  { id: "done", icon: "trophy", hue: 70 },
  { id: "rout", icon: "routine", hue: 145 },
  { id: "mail", icon: "mail", hue: 235 },
  { id: "news", icon: "gazette", hue: 352 },
  { id: "mem", icon: "memory", hue: 278 },
];

/**
 * 저장소의 창 상태를 함대 창의 화면 하나로 읽는다. 여는 함수는 예전 그대로고, 어느 것으로 열든 그 화면이 바로 나온다.
 * 루틴은 저장소 밖(무대의 상태)에 있어 맨 나중에 본다. 다른 것이 열려 있으면 그쪽이 나중에 연 것이다.
 */
export function resolveWorldFleetPage(
  store: Pick<WorldStoreSnapshot, "warRoomOpen" | "questBoardOpen" | "questBoardInitialTab" | "mailboxOpen" | "gazetteOpen">,
  warRoomTab: WorldWarRoomTab,
  routineBoardOpen: boolean,
): WorldFleetPageId | null {
  if (store.warRoomOpen) return warRoomTab === "memory" ? "mem" : "war";
  if (store.questBoardOpen) return store.questBoardInitialTab === "completed" ? "done" : "quest";
  if (store.mailboxOpen) return "mail";
  if (store.gazetteOpen) return "news";
  return routineBoardOpen ? "rout" : null;
}

/** 창이 화면마다 넣어 주는 것. 무대는 나머지만 넘긴다. */
type Shared = "snapshot" | "deps" | "locale" | "questData" | "data" | "actors" | "villages" | "onClose";

export interface WorldFleetWindowProps {
  readonly page: WorldFleetPageId;
  readonly snapshot: WorldSnapshot;
  readonly questData: WorldQuestBoardData;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly mailUnread: boolean;
  /** 목차에서 고른 화면을 연다. 저장소의 여는 함수를 그대로 부른다. */
  readonly onSelect: (page: WorldFleetPageId) => void;
  readonly onClose: () => void;
  readonly war: Omit<ComponentProps<typeof WorldWarPage>, Shared | "onCompareMemory">;
  readonly quest: Omit<ComponentProps<typeof WorldQuestPage>, Shared>;
  readonly done: Omit<ComponentProps<typeof WorldTrophyPage>, Shared>;
  readonly rout: Omit<ComponentProps<typeof WorldRoutinePage>, Shared>;
  readonly mail: Omit<ComponentProps<typeof WorldMailPage>, Shared>;
  readonly news: Omit<ComponentProps<typeof WorldGazettePage>, Shared>;
  readonly mem: Omit<ComponentProps<typeof WorldMemoryPage>, Shared | "initialMode" | "initialSharedTheaterId" | "deepLinkNonce">;
}

/** 함대 창: 상황실, 퀘스트, 전과, 루틴, 우체통, 일보, 기억 서고가 한 창의 일곱 화면이다. */
export function WorldFleetWindow({ page, snapshot, questData, deps, locale, mailUnread, onSelect, onClose, war, quest, done, rout, mail, news, mem }: WorldFleetWindowProps) {
  const t = getWorldT(locale);
  const [compare, setCompare] = useState<{ readonly theaterId: string; readonly nonce: number } | null>(null);
  const openCompare = useCallback((theaterId: string) => {
    setCompare((prev) => ({ theaterId, nonce: (prev?.nonce ?? 0) + 1 }));
    onSelect("mem");
  }, [onSelect]);

  const shared = { snapshot, deps, locale, onClose };
  const body = page === "war" ? <WorldWarPage {...war} {...shared} questData={questData} onCompareMemory={openCompare} />
    : page === "quest" ? <WorldQuestPage {...quest} data={questData} actors={snapshot.actors} deps={deps} onClose={onClose} />
      : page === "done" ? <WorldTrophyPage {...done} data={questData} actors={snapshot.actors} villages={snapshot.villages} deps={deps} onClose={onClose} />
        : page === "rout" ? <WorldRoutinePage {...rout} {...shared} />
          : page === "mail" ? <WorldMailPage {...mail} {...shared} questData={questData} />
            : page === "news" ? <WorldGazettePage {...news} snapshot={snapshot} locale={locale} questData={questData} onClose={onClose} />
              : <WorldMemoryPage {...mem} snapshot={snapshot} deps={deps} locale={locale} initialMode={compare ? "compare" : undefined} initialSharedTheaterId={compare?.theaterId} deepLinkNonce={compare?.nonce} />;
  if (STANDALONE.includes(page)) return body;

  const extras: Partial<Record<WorldFleetPageId, Pick<KitWindowSection<WorldFleetPageId>, "count" | "attention" | "dot">>> = {
    war: { count: snapshot.villages.length },
    quest: { attention: questData.totalUrgentCount },
    done: { count: Math.max(questData.completedMissions.length, questData.trophyHall?.totalCompletedCount ?? 0) || undefined },
    rout: { count: snapshot.routines?.length || undefined },
    mail: { dot: mailUnread },
  };
  return (
    <KitWindow
      title={t("theWorld.fleet2.title")}
      sections={PAGES.map((item) => ({ ...item, label: t(`theWorld.fleet2.page.${item.id}`), ...extras[item.id] }))}
      current={page}
      onSelect={onSelect}
      onClose={onClose}
      closeLabel={t("theWorld.fleet2.close")}
      escape={page === "war" ? "close" : "blur-editable"}
      testId="world-fleet-window"
    >
      {body}
    </KitWindow>
  );
}
