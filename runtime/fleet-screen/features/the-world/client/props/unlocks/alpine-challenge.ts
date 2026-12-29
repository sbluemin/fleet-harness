import type { PropUnlocks } from "../contract.js";

export default {
  "alpine-challenge-frost-scarf": {
    hint: { ko: "설산 눈썰매 도전 1단계를 성공하세요.", en: "Clear stage 1 of the alpine sled challenge." },
    unlock: { kind: "record", id: "challenge:alpine-sled", min: 1 },
  },
  "alpine-challenge-snowflake-steps": {
    hint: { ko: "설산 눈썰매 도전 1단계를 완벽하게 성공하세요.", en: "Clear stage 1 of the alpine sled challenge perfectly." },
    unlock: { kind: "record", id: "challenge:alpine-sled:perfect", min: 1 },
  },
  "alpine-challenge-icicle-crown": {
    hint: { ko: "설산 눈썰매 도전 2단계를 성공하세요.", en: "Clear stage 2 of the alpine sled challenge." },
    unlock: { kind: "record", id: "challenge:alpine-sled", min: 2 },
  },
  "alpine-challenge-aurora-sled": {
    hint: { ko: "설산 눈썰매 도전 2단계를 완벽하게 성공하세요.", en: "Clear stage 2 of the alpine sled challenge perfectly." },
    unlock: { kind: "record", id: "challenge:alpine-sled:perfect", min: 2 },
  },
  "alpine-challenge-frost-wolf": {
    hint: { ko: "설산 눈썰매 도전 3단계를 성공하세요.", en: "Clear stage 3 of the alpine sled challenge." },
    unlock: { kind: "record", id: "challenge:alpine-sled", min: 3 },
  },
} satisfies PropUnlocks;
