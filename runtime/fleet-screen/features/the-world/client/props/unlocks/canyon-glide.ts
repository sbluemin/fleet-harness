import { challengePerfectRecordId, challengeRecordId } from "../../../shared/world-challenge.js";
import type { PropUnlocks } from "../contract.js";

const cleared = challengeRecordId("canyon-glide");

const perfect = challengePerfectRecordId("canyon-glide");

export default {
  "canyon-glide-goggles": {
    hint: { ko: "협곡 활공 1단계에 성공하세요.", en: "Clear stage 1 of the canyon glide." },
    unlock: { kind: "record", id: cleared },
  },
  "canyon-glide-kite-trail": {
    hint: { ko: "협곡 활공 1단계를 완벽하게 성공하세요.", en: "Clear stage 1 of the canyon glide perfectly." },
    unlock: { kind: "record", id: perfect },
  },
  "canyon-glide-storm-cape": {
    hint: { ko: "협곡 활공 2단계에 성공하세요.", en: "Clear stage 2 of the canyon glide." },
    unlock: { kind: "record", id: cleared, min: 2 },
  },
  "canyon-glide-vortex-compass": {
    hint: { ko: "협곡 활공 2단계를 완벽하게 성공하세요.", en: "Clear stage 2 of the canyon glide perfectly." },
    unlock: { kind: "record", id: perfect, min: 2 },
  },
  "canyon-glide-thunderbird": {
    hint: { ko: "협곡 활공 3단계에 성공하세요.", en: "Clear stage 3 of the canyon glide." },
    unlock: { kind: "record", id: cleared, min: 3 },
  },
} satisfies PropUnlocks;
