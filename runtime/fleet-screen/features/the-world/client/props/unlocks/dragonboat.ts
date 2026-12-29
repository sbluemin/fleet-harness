import type { PropUnlocks } from "../contract.js";

const CLEAR = "challenge:wetland-dragonboat";

const PERFECT = `${CLEAR}:perfect`;

export default {
  "dragonboat-drumstick": {
    hint: { ko: "반딧불 습지에서 용선 경주 1단계를 성공하세요.", en: "Clear tier 1 of the dragon boat race in the Firefly Wetland." },
    unlock: { kind: "record", id: CLEAR, min: 1 },
  },
  "dragonboat-lotus-crown": {
    hint: { ko: "용선 경주 1단계를 완벽하게 성공하세요.", en: "Clear tier 1 of the dragon boat race perfectly." },
    unlock: { kind: "record", id: PERFECT, min: 1 },
  },
  "dragonboat-mist-cape": {
    hint: { ko: "용선 경주 2단계를 성공하세요.", en: "Clear tier 2 of the dragon boat race." },
    unlock: { kind: "record", id: CLEAR, min: 2 },
  },
  "dragonboat-dragon-lantern": {
    hint: { ko: "용선 경주 2단계를 완벽하게 성공하세요.", en: "Clear tier 2 of the dragon boat race perfectly." },
    unlock: { kind: "record", id: PERFECT, min: 2 },
  },
  "dragonboat-azure-dragon": {
    hint: { ko: "용선 경주 3단계에서 유령 용선을 따라잡으세요.", en: "Catch the ghost boat in tier 3 of the dragon boat race." },
    unlock: { kind: "record", id: CLEAR, min: 3 },
  },
} satisfies PropUnlocks;
