import type { PropUnlocks } from "../contract.js";

const prize = (id: string, ko: string, en: string) => ({
  hint: { ko, en },
  unlock: { kind: "record" as const, id: "festival:" + id },
});

export default {
  "festival-lantern": prize("lantern", "설날 축제에서 소원을 띄우세요.", "Float a wish during Seollal."),
  "festival-blossoms": prize("blossoms", "벚꽃 축제에서 화관을 엮으세요.", "Weave a crown at the blossom festival."),
  "festival-sparkler": prize("sparkler", "여름 불꽃 축제에서 불꽃을 쏘세요.", "Launch fireworks during the summer festival."),
  "festival-moon": prize("moon", "한가위 축제에서 송편을 빚으세요.", "Shape songpyeon during Chuseok."),
  "festival-parcel": prize("parcel", "크리스마스 축제에서 선물을 배달하세요.", "Deliver gifts during the Christmas festival."),
} satisfies PropUnlocks;
