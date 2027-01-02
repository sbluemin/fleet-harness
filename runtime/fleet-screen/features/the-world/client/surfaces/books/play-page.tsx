import type { ConsoleLocale } from "@fleet-console/i18n";
import { worldDay, worldSailings } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { challengeRecordId } from "../../../shared/world-challenge.js";
import { pickActivityText, type WorldActivityStorage } from "../../activities/activity-contract.js";
import type { NotebookActivity } from "../../activities/activity-registry.js";
import { WORLD_ACTIVITY_REGISTRY } from "../../activities/index.js";
import { sailingRule } from "../../activities/sailings.js";
import { chapters, STAR_RECORD } from "../../activities/star-trail/chapters.js";
import { visitShard } from "../../activities/star-trail/travel.js";
import { getWorldT } from "../../i18n/index.js";
import { setStampBookOpen, useWorldCollection } from "../../world-store.js";
import { KitPage, KitPips } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";

export interface WorldPlayPageProps {
  readonly onPhoto?: (() => void) | undefined;
  readonly onFleet?: (() => void) | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly storage: WorldActivityStorage;
  readonly onVisit: (activity: NotebookActivity, label: string, sailingDay?: number) => void;
}

/** 출항 카드의 두 색(oklch 색상 각). 놀이가 있는 땅의 색을 따른다. */
const CARD_HUES: Readonly<Record<string, readonly [number, number]>> = {
  "canyon-glide": [48, 30],
  "angel-rings": [75, 320],
  "alpine-sled": [235, 262],
  "harbor-surf": [205, 245],
  "naval-salute": [25, 350],
  "wetland-dragonboat": [0, 300],
  "forest-swing": [150, 175],
  "maple-seesaw": [60, 25],
  "sunflower-balloon": [85, 50],
};

const TIERS = 3;

export function WorldPlayPage({ locale, storage, onVisit, onFleet, onPhoto }: WorldPlayPageProps) {
  const t = getWorldT(locale);
  const [day, setDay] = useState(() => worldDay());
  useEffect(() => {
    const timer = window.setInterval(() => setDay(worldDay()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const progress = useWorldCollection()?.sailings;
  const cleared = progress?.day === day ? progress.cleared : [];
  const sailings = worldSailings(day);

  const row = (key: string, icon: WorldIconName, name: string, go: () => void, action: string, done?: ReactNode) => (
    <li key={key}>
      <button type="button" className="twk-row" onClick={go}>
        <WorldIcon name={icon} size={18} />
        <b className="twk-main twk-one">{name}</b>
        {done}
        <span className="twk-acts"><span className="twk-btn is-sm">{action}</span></span>
      </button>
    </li>
  );

  return (
    <KitPage tools={<>
      <span className="twk-sub twk-sp">{t(cleared.length >= sailings.length ? "theWorld.books2.book.sailingsDone" : "theWorld.books2.book.sailingsHint")}</span>
      <KitPips done={cleared.length} total={sailings.length} />
    </>}>
      <div className="twk-books-sailings" role="group" aria-label={t("theWorld.books2.book.sailings")}>
        {sailings.map((id) => {
          const activity = WORLD_ACTIVITY_REGISTRY.notebook.find((item) => item.id === id);
          if (!activity) return null;
          const name = pickActivityText(activity.entry.name, locale);
          const done = cleared.includes(id);
          const [from, to] = CARD_HUES[id] ?? [];
          return (
            <button key={id} type="button" className={done ? "is-done" : undefined}
              style={{ "--twk-books-from": from, "--twk-books-to": to } as CSSProperties}
              onClick={() => onVisit(activity, name, day)}>
              <WorldIcon name={done ? "trophy" : activity.entry.icon ?? "flag"} size={26} />
              <b>{name}</b>
              <span>{done ? t("theWorld.books2.book.sailingDone") : pickActivityText(sailingRule(id, day), locale)}</span>
            </button>
          );
        })}
      </div>
      <div className="twk-body twk-scroll">
        <ul className="twk-books-plays">
          {WORLD_ACTIVITY_REGISTRY.notebook.map((activity) => {
            const { id, entry, challenge, destination } = activity;
            if (entry.requires && !storage.getRecord(entry.requires)) return null;
            const name = pickActivityText(entry.name, locale);
            if (id === "star-trail" && destination) {
              const count = storage.getRecord(STAR_RECORD);
              return row(id, "sparkle", name, () => { setStampBookOpen(false); visitShard(count); }, t("theWorld.books2.book.go"),
                <span className="twk-dim">{count}/{chapters.length}</span>);
            }
            return row(id, entry.icon ?? "flag", name, () => onVisit(activity, name),
              t(destination ? "theWorld.books2.book.go" : "theWorld.books2.book.start"),
              challenge ? <KitPips done={storage.getRecord(challengeRecordId(id))} total={TIERS} /> : undefined);
          })}
          {onFleet ? row("expeditions", "compass", t("theWorld.books2.book.expeditions"), onFleet, t("theWorld.books2.book.go")) : null}
          {onPhoto ? row("photo", "camera", t("theWorld.books2.book.photoMissions"), onPhoto, t("theWorld.books2.book.open")) : null}
        </ul>
      </div>
    </KitPage>
  );
}
