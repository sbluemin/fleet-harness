import type { PropUnlocks } from "../contract.js";

export default {
  "angel-feather-steps": {
    hint: { ko: "천사의 고리 1단계를 성공하세요.", en: "Clear stage 1 of Angel Rings." },
    unlock: { kind: "record", id: "challenge:angel-rings", min: 1 },
  },
  "angel-harp": {
    hint: { ko: "천사의 고리 1단계를 완벽하게 성공하세요.", en: "Clear stage 1 of Angel Rings perfectly." },
    unlock: { kind: "record", id: "challenge:angel-rings:perfect", min: 1 },
  },
  "angel-wings": {
    hint: { ko: "천사의 고리 2단계를 성공하세요.", en: "Clear stage 2 of Angel Rings." },
    unlock: { kind: "record", id: "challenge:angel-rings", min: 2 },
  },
  "angel-halo": {
    hint: { ko: "천사의 고리 2단계를 완벽하게 성공하세요.", en: "Clear stage 2 of Angel Rings perfectly." },
    unlock: { kind: "record", id: "challenge:angel-rings:perfect", min: 2 },
  },
  "angel-little-seraph": {
    hint: { ko: "천사의 고리 3단계를 성공하세요.", en: "Clear stage 3 of Angel Rings." },
    unlock: { kind: "record", id: "challenge:angel-rings", min: 3 },
  },
} satisfies PropUnlocks;
