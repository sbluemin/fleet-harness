import { challengePerfectRecordId, challengeRecordId } from "../../../shared/world-challenge.js";
import { DEVIL_RINGS_ID, DEVIL_UNLOCK } from "../../activities/angel-rings/devil.js";
import type { PropUnlocks } from "../contract.js";

const clear = challengeRecordId(DEVIL_RINGS_ID);
const perfect = challengePerfectRecordId(DEVIL_RINGS_ID);
const riddle = {
  until: DEVIL_UNLOCK,
  text: {
    ko: "하늘의 선물을 모두 품고 마지막 문까지 흐트러짐 없이 날면, 문이 다른 얼굴을 보여 준대요.",
    en: "They say the last gate reveals another face if you gather every gift of the sky and fly a flawless path to it.",
  },
};

export default {
  "devil-ember-steps": {
    riddle,
    hint: { ko: "악마의 고리 1단계를 성공하세요.", en: "Clear stage 1 of Devil Rings." },
    unlock: { kind: "record", id: clear, min: 1 },
  },
  "devil-mischief-trident": {
    riddle,
    hint: { ko: "악마의 고리 1단계를 완벽하게 성공하세요.", en: "Clear stage 1 of Devil Rings perfectly." },
    unlock: { kind: "record", id: perfect, min: 1 },
  },
  "devil-wings": {
    riddle,
    hint: { ko: "악마의 고리 2단계를 성공하세요.", en: "Clear stage 2 of Devil Rings." },
    unlock: { kind: "record", id: clear, min: 2 },
  },
  "devil-horn-halo": {
    riddle,
    hint: { ko: "악마의 고리 2단계를 완벽하게 성공하세요.", en: "Clear stage 2 of Devil Rings perfectly." },
    unlock: { kind: "record", id: perfect, min: 2 },
  },
  "devil-little-imp": {
    riddle,
    hint: { ko: "악마의 고리 3단계를 성공하세요.", en: "Clear stage 3 of Devil Rings." },
    unlock: { kind: "record", id: clear, min: 3 },
  },
} satisfies PropUnlocks;
