import type { PropUnlocks } from "../contract.js";

export default {
  "forest-swing-vine-necklace": {
    hint: { ko: "고대 숲에서 덩굴을 타고 건너가 구리 종을 울리세요.", en: "Swing through the ancient forest and ring the copper bell." },
    unlock: { kind: "record", id: "challenge:forest-swing", min: 1 },
  },
  "forest-swing-firefly-trail": {
    hint: { ko: "한 번도 떨어지지 않고 목표 시간 안에 구리 종을 울리세요.", en: "Ring the copper bell within the target time without a single fall." },
    unlock: { kind: "record", id: "challenge:forest-swing:perfect", min: 1 },
  },
  "forest-swing-elder-antlers": {
    hint: { ko: "덩굴을 타고 더 높이 올라 은빛 종을 울리세요.", en: "Swing higher and ring the silver bell." },
    unlock: { kind: "record", id: "challenge:forest-swing", min: 2 },
  },
  "forest-swing-spirit-lantern": {
    hint: { ko: "한 번도 떨어지지 않고 목표 시간 안에 은빛 종을 울리세요.", en: "Ring the silver bell within the target time without a single fall." },
    unlock: { kind: "record", id: "challenge:forest-swing:perfect", min: 2 },
  },
  "forest-swing-world-tree-ring": {
    hint: { ko: "나무 꼭대기까지 올라 황금 종을 울리세요.", en: "Climb to the treetop and ring the golden bell." },
    unlock: { kind: "record", id: "challenge:forest-swing", min: 3 },
  },
} satisfies PropUnlocks;
