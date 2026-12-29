import type { PropUnlocks } from "../contract.js";

const cleared = "challenge:maple-seesaw";

const perfect = "challenge:maple-seesaw:perfect";

export default {
  "maple-seesaw-pin": {
    hint: { ko: "단풍 널뛰기 1단계에서 성공하세요.", en: "Clear tier 1 of Maple Seesaw." },
    unlock: { kind: "record", id: cleared, min: 1 },
  },
  "maple-seesaw-steps": {
    hint: { ko: "단풍 널뛰기 1단계를 완벽하게 성공하세요.", en: "Clear tier 1 of Maple Seesaw perfectly." },
    unlock: { kind: "record", id: perfect, min: 1 },
  },
  "maple-seesaw-fan": {
    hint: { ko: "단풍 널뛰기 2단계에서 성공하세요.", en: "Clear tier 2 of Maple Seesaw." },
    unlock: { kind: "record", id: cleared, min: 2 },
  },
  "maple-seesaw-foxfire": {
    hint: { ko: "단풍 널뛰기 2단계를 완벽하게 성공하세요.", en: "Clear tier 2 of Maple Seesaw perfectly." },
    unlock: { kind: "record", id: perfect, min: 2 },
  },
  "maple-seesaw-nine-tails": {
    hint: { ko: "단풍 널뛰기 3단계에서 성공하세요.", en: "Clear tier 3 of Maple Seesaw." },
    unlock: { kind: "record", id: cleared, min: 3 },
  },
} satisfies PropUnlocks;
