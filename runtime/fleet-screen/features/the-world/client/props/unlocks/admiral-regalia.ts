import type { PropUnlocks } from "../contract.js";

const CLEAR = "challenge:naval-salute";
const PERFECT = `${CLEAR}:perfect`;

export default {
  "admiral-regalia-sextant": {
    hint: { ko: "해군기지에서 예포 사격 1단계를 성공하세요.", en: "Clear stage 1 of the naval salute at the naval base." },
    unlock: { kind: "record", id: CLEAR, min: 1 },
  },
  "admiral-regalia-glass": {
    hint: { ko: "예포 사격 1단계를 완벽하게 성공하세요.", en: "Get a perfect score on stage 1 of the naval salute." },
    unlock: { kind: "record", id: PERFECT, min: 1 },
  },
  "admiral-regalia-cord": {
    hint: { ko: "예포 사격 2단계를 성공하세요.", en: "Clear stage 2 of the naval salute." },
    unlock: { kind: "record", id: CLEAR, min: 2 },
  },
  "admiral-regalia-coat": {
    hint: { ko: "예포 사격 2단계를 완벽하게 성공하세요.", en: "Get a perfect score on stage 2 of the naval salute." },
    unlock: { kind: "record", id: PERFECT, min: 2 },
  },
  "admiral-regalia-flagship": {
    hint: { ko: "예포 사격 3단계를 성공하세요.", en: "Clear stage 3 of the naval salute." },
    unlock: { kind: "record", id: CLEAR, min: 3 },
  },
} satisfies PropUnlocks;
