import { MenuCheckGlyph } from "@fleet-console/ui/react";
import { FLEET_FEED_TOPICS, FLEET_FEED_VIEWS, type FleetFeedTopic, type FleetFeedView } from "../shared/feed.js";
import { setFleetFeedView, toggleFleetFeedPref, useFleetFeedPrefs } from "./feed-prefs.js";
import { feedText, type FleetFeedMessageKey } from "./i18n.js";
import "./fleet-feed.css";

const VIEW_WORD: Readonly<Record<FleetFeedView, FleetFeedMessageKey>> = { all: "viewAll", chat: "viewChat", action: "viewAction", system: "viewSystem" };
const TOPIC_WORD: Readonly<Record<FleetFeedTopic, FleetFeedMessageKey>> = {
  commodoreSpeech: "topicCommodoreSpeech", playerWhisper: "topicPlayerWhisper", crewSpeech: "topicCrewSpeech", peerMail: "topicPeerMail",
  asks: "topicAsks", tools: "topicTools", systemWake: "topicSystemWake", systemError: "topicSystemError",
};
/** 볼 것과 종류의 이름. 더 월드도 이것으로 적는다. */
export const fleetFeedViewName = (view: FleetFeedView, language: string): string => feedText(language)(VIEW_WORD[view]);
export const fleetFeedTopicName = (topic: FleetFeedTopic, language: string): string => feedText(language)(TOPIC_WORD[topic]);

/** 무엇을 볼지 고른다. 위에서 묶음을 고르고, 아래에서 그 묶음에 넣을 종류를 켜고 끈다. */
export function FleetFeedViewPicker({ language, query, onQuery }: {
  readonly language: "en" | "ko";
  readonly query?: string | undefined;
  readonly onQuery?: ((query: string) => void) | undefined;
}) {
  const text = feedText(language);
  const { view, filters } = useFleetFeedPrefs();
  return (
    <div className="fleet-feed-picker">
      {onQuery ? (
        <label className="fleet-feed-find">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.6" /><path d="m13.5 13.5-2.6-2.6" /></svg>
          <input type="search" value={query ?? ""} placeholder={text("find")} aria-label={text("find")} autoComplete="off" spellCheck={false}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); onQuery(""); } }} />
        </label>
      ) : null}
      <div role="radiogroup" aria-label={text("see")}>
        {FLEET_FEED_VIEWS.map((one) => (
          <button key={one} type="button" role="radio" aria-checked={view === one} className="fleet-feed-pick" onClick={() => setFleetFeedView(one)}>
            <span>{fleetFeedViewName(one, language)}</span>{view === one ? <MenuCheckGlyph /> : null}
          </button>
        ))}
      </div>
      <div role="group" aria-label={text("seeIn", { view: fleetFeedViewName(view, language) })}>
        <p className="fleet-feed-picker-title">{text("seeIn", { view: fleetFeedViewName(view, language) })}</p>
        {FLEET_FEED_TOPICS.map((topic) => (
          <button key={topic} type="button" role="checkbox" aria-checked={filters[view][topic]} className="fleet-feed-pick" onClick={() => toggleFleetFeedPref(view, topic)}>
            <span>{fleetFeedTopicName(topic, language)}</span>{filters[view][topic] ? <MenuCheckGlyph /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
