import { useEffect, useState } from "react";
import { worldDay, worldSailings } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { sailingRule } from "../activities/sailings.js";
import { useWorldCollection } from "../world-store.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { challengeRecordId } from "../../shared/world-challenge.js";
import { pickActivityText, type WorldActivityStorage } from "../activities/activity-contract.js";
import type { NotebookActivity } from "../activities/activity-registry.js";
import { setStampBookOpen } from "../world-store.js";
import { visitShard } from "../activities/star-trail/travel.js";
import { chapters, STAR_RECORD } from "../activities/star-trail/chapters.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { WorldIcon } from "./world-icons.js";

export interface PlayBookProps {
  readonly onPhoto?: () => void;
  readonly onFleet?: (() => void) | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly storage: WorldActivityStorage;
  readonly onVisit: (activity: NotebookActivity, label: string, sailingDay?: number) => void;
}

export function WorldPlayBook({ locale, storage, onVisit, onFleet, onPhoto }: PlayBookProps) {
  const en = locale === "en";
  const [day, setDay] = useState(() => worldDay());
  useEffect(() => {
    const timer = window.setInterval(() => setDay(worldDay()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const progress = useWorldCollection()?.sailings;
  const cleared = progress?.day === day ? progress.cleared : [];
  return (
    <div className="the-world-panel-body the-world-stamp-body">
      <section className="the-world-sailings">
        <header>
          <WorldIcon name="compass" size={20} tone="cerulean" />
          <strong>{en ? "Today's sailings" : "오늘의 출항"}</strong>
          <span>{cleared.length}/3</span>
          <WorldIcon name="crate" size={16} tone="amber" />
          {cleared.length === 3 ? (en ? "Box earned" : "보급 상자 획득") : (en ? "Clear all three for a box" : "셋 다 성공하면 보급 상자")}
        </header>
        <div>
          {worldSailings(day).map(id => {
            const activity = WORLD_ACTIVITY_REGISTRY.notebook.find(item => item.id === id);
            if (!activity) return null;
            const name = pickActivityText(activity.entry.name, locale);
            const done = cleared.includes(id);
            return (
              <button key={id} type="button" onClick={() => onVisit(activity, name, day)}>
                <WorldIcon name={done ? "trophy" : activity.entry.icon ?? "flag"} size={20} tone={done ? "amber" : "cerulean"} />
                <strong>{name}</strong>
                <span>{done ? (en ? "Cleared" : "완료") : pickActivityText(sailingRule(id, day), locale)}</span>
              </button>
            );
          })}
        </div>
      </section>
      <div className="the-world-play-list">
        {onPhoto && <button type="button" onClick={onPhoto}>
          <WorldIcon name="camera" size={18} tone="cerulean" />
          <strong>{en ? "World album" : "월드 사진첩"}</strong>
          <span>{en ? "Photo missions" : "사진 미션"}</span>
        </button>}
        {onFleet && <button type="button" onClick={onFleet}>
          <WorldIcon name="compass" size={18} tone="cerulean" />
          <strong>{en ? "Expeditions" : "목표 원정대"}</strong>
          <span>{en ? "Pier" : "부두로"}</span>
        </button>}
        {WORLD_ACTIVITY_REGISTRY.notebook.map(activity => {
          const { id, entry, challenge, destination } = activity;
          if (entry.requires && !storage.getRecord(entry.requires)) return null;
          const name = pickActivityText(entry.name, locale);
          if (id === "star-trail" && destination) {
            const count = storage.getRecord(STAR_RECORD);
            return (
              <button type="button" key={id} onClick={() => { setStampBookOpen(false); visitShard(count); }}>
                <WorldIcon name="sparkle" size={18} tone="amber" />
                <strong>{name}</strong>
                <span>{count}/{chapters.length}</span>
                <span>{en ? "Visit" : "이동"}</span>
              </button>
            );
          }
          return (
            <button type="button" key={id} onClick={() => onVisit(activity, name)}>
              <WorldIcon name={entry.icon ?? "flag"} size={18} tone="amber" />
              <strong>{name}</strong>
              {challenge && <span>{storage.getRecord(challengeRecordId(id))}/3</span>}
              <span>{destination ? (en ? "Visit" : "이동") : (en ? "Play" : "도전")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
