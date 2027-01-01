import type { ConsoleLocale } from "@fleet-console/i18n";
import { challengeRecordId } from "../../shared/world-challenge.js";
import { pickActivityText, type WorldActivityStorage } from "../activities/activity-contract.js";
import type { NotebookActivity } from "../activities/activity-registry.js";
import { chapters, nextChapter, STAR_RECORD } from "../activities/star-trail/chapters.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { WorldIcon } from "./world-icons.js";

export interface PlayBookProps {
  readonly locale: ConsoleLocale | undefined;
  readonly storage: WorldActivityStorage;
  readonly onVisit: (activity: NotebookActivity, label: string) => void;
}

export function WorldPlayBook({ locale, storage, onVisit }: PlayBookProps) {
  const en = locale === "en";
  return (
    <div className="the-world-panel-body the-world-stamp-body">
      <div className="the-world-play-list">
        {WORLD_ACTIVITY_REGISTRY.notebook.map(activity => {
          const { id, entry, challenge, destination } = activity;
          if (entry.requires && !storage.getRecord(entry.requires)) return null;
          const name = pickActivityText(entry.name, locale);
          if (id === "star-trail" && destination) {
            const count = storage.getRecord(STAR_RECORD);
            const page = nextChapter(count);
            const target = { ...destination, worldX: page.startX, worldZ: page.startZ };
            return (
              <button type="button" key={id} onClick={() => onVisit({ ...activity, destination: target }, name)}>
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
