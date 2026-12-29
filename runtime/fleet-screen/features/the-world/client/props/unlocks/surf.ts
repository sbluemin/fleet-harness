import type { PropUnlocks } from "../contract.js";

const cleared = "challenge:harbor-surf";

const perfect = "challenge:harbor-surf:perfect";

export default {
  "surf-coral": {
    hint: { ko: "부두 끝 서핑 오두막에서 외항 파도타기 1단계를 깨요.", en: "Clear tier 1 of Outer Harbor Surf at the end of the pier." },
    unlock: { kind: "record", id: cleared, min: 1 },
  },
  "surf-spray": {
    hint: { ko: "외항 파도타기 1단계에서 넘어지지 않고 모든 부표를 지나요.", en: "Pass every gate without a fall in tier 1 of Outer Harbor Surf." },
    unlock: { kind: "record", id: perfect, min: 1 },
  },
  "surf-crown": {
    hint: { ko: "외항 파도타기 2단계를 깨요.", en: "Clear tier 2 of Outer Harbor Surf." },
    unlock: { kind: "record", id: cleared, min: 2 },
  },
  "surf-jelly-lamp": {
    hint: { ko: "외항 파도타기 2단계에서 넘어지지 않고 모든 부표를 지나며 묘기 1600점을 채워요.", en: "In tier 2, pass every gate without a fall and score 1600 trick points." },
    unlock: { kind: "record", id: perfect, min: 2 },
  },
  "surf-sea-dragon": {
    hint: { ko: "외항 파도타기 3단계에서 폭풍 속 파도 터널을 빠져나와요.", en: "Escape the storm tunnel in tier 3 of Outer Harbor Surf." },
    unlock: { kind: "record", id: cleared, min: 3 },
  },
} satisfies PropUnlocks;
