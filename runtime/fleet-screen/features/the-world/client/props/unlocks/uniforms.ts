import type { PropUnlocks } from "../contract.js";

export default {
  "uniforms-beret": {
    hint: { ko: "목표 1개 완료", en: "Complete 1 objective" },
    unlock: { kind: "record", source: "world", id: "completed" },
  },
  "uniforms-cravat": {
    hint: { ko: "항해 도장 1개 수집", en: "Collect 1 voyage stamp" },
    unlock: { kind: "record", source: "stamp", id: "total" },
  },
  "uniforms-dispatch": {
    hint: { ko: "트로피에 증거 1개 남기기", en: "Collect 1 piece of trophy evidence" },
    unlock: { kind: "record", source: "world", id: "evidence" },
  },
  "uniforms-hourglass": {
    hint: { ko: "오늘 모닥불 집중 1회 완료", en: "Finish 1 campfire focus session today" },
    unlock: { kind: "record", source: "world", id: "focusToday" },
  },
  "uniforms-bullhorn": {
    hint: { ko: "마을 등급 2 달성", en: "Reach village tier 2" },
    unlock: { kind: "record", source: "world", id: "villageTier", min: 2 },
  },
  "uniforms-radio": {
    hint: { ko: "목표 3개 완료", en: "Complete 3 objectives" },
    unlock: { kind: "record", source: "world", id: "completed", min: 3 },
  },
  "uniforms-aviator": {
    hint: { ko: "편대 하늘 순찰 도장 획득", en: "Earn the Squadron Wingmen stamp" },
    unlock: { kind: "record", source: "stamp", id: "squadron_flight" },
  },
  "uniforms-colors": {
    hint: { ko: "트로피에 PR 1개 남기기", en: "Collect 1 trophy PR" },
    unlock: { kind: "record", source: "world", id: "prs" },
  },
  "uniforms-merit": {
    hint: { ko: "목표 5개 완료와 트로피 증거 3개", en: "Complete 5 objectives and collect 3 pieces of trophy evidence" },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", source: "world", id: "completed", min: 5 },
        { kind: "record", source: "world", id: "evidence", min: 3 },
      ],
    },
  },
  "uniforms-boosters": {
    hint: { ko: "별빛 링 에이스 도장 획득", en: "Earn the Starlight Ring Ace stamp" },
    unlock: { kind: "record", source: "stamp", id: "sky_ring_combo" },
  },
  "uniforms-airship": {
    hint: { ko: "항해 도장 5개 수집", en: "Collect 5 voyage stamps" },
    unlock: { kind: "record", source: "stamp", id: "total", min: 5 },
  },
  "uniforms-baton": {
    hint: { ko: "목표 10개 완료", en: "Complete 10 objectives" },
    unlock: { kind: "record", source: "world", id: "completed", min: 10 },
  },
  "uniforms-biplane": {
    hint: { ko: "편대 하늘 순찰 도장과 목표 15개 완료", en: "Earn the Squadron Wingmen stamp and complete 15 objectives" },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", source: "stamp", id: "squadron_flight" },
        { kind: "record", source: "world", id: "completed", min: 15 },
      ],
    },
  },
  "uniforms-wings": {
    hint: { ko: "마을 등급 4 달성과 목표 25개 완료", en: "Reach village tier 4 and complete 25 objectives" },
    unlock: {
      kind: "all",
      conditions: [
        { kind: "record", source: "world", id: "villageTier", min: 4 },
        { kind: "record", source: "world", id: "completed", min: 25 },
      ],
    },
  },
  "uniforms-star-halo": {
    hint: { ko: "함대 제복과 훈장 14종 수집", en: "Collect all 14 Fleet Uniforms and Honors" },
    unlock: { kind: "complete" },
  },
} satisfies PropUnlocks;
