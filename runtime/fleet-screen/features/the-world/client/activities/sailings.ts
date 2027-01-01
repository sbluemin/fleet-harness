import { worldSailings } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { ActivityLocalizedText, WorldChallengeAtmosphere } from "./activity-contract.js";

const skies = {
  snow: { weather: "snow", fog: 0.52 },
  shower: { weather: "rain", fog: 0.28 },
  mist: { weather: "clear", fog: 0.36 },
  night: { time: "night" },
  sunset: { time: "sunset" },
} satisfies Record<string, WorldChallengeAtmosphere>;

function sailingKind(id: string, day: number) {
  const [wind, weather] = worldSailings(day);
  if (id === wind) return "headwind";
  if (id === weather) {
    if (id === "alpine-sled") return "snow";
    return id === "harbor-surf" ? "shower" : "mist";
  }
  return Math.floor(day / 4) % 2 ? "sunset" : "night";
}

export function sailingSky(id: string, day: number) {
  const kind = sailingKind(id, day);
  return kind === "headwind" ? undefined : skies[kind];
}

export function sailingRule(id: string, day: number): ActivityLocalizedText {
  switch (sailingKind(id, day)) {
    case "headwind": return { ko: "맞바람을 가르며", en: "Into a headwind" };
    case "mist": return { ko: "안개 낀 바다", en: "Foggy seas" };
    case "snow": return { ko: "눈보라 속 출발", en: "Snow squall" };
    case "shower": return { ko: "소나기 속에서", en: "In a shower" };
    case "night": return { ko: "한밤의 도전", en: "After dark" };
    case "sunset": return { ko: "노을이 질 때", en: "At sunset" };
  }
}
