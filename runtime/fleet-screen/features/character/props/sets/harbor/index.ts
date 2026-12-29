import type { OutfitSet } from "../../contract.js";

export default {
  id: "harbor",
  name: { ko: "바다와 항구", en: "Sea & Harbor" },
  props: [
    {
      id: "harbor-bucket", slot: "head", rarity: "common",
      name: { ko: "찌 달린 벙거지", en: "Bobber Bucket Hat" },
      description: { ko: "챙에 빨간 찌를 꽂아 둔 햇빛 가리개예요.", en: "A sunny yellow hat with a spare bobber tucked into its band." },
      model: "bucket.glb",
    },
    {
      id: "harbor-skiff", slot: "head", rarity: "common",
      name: { ko: "종이배 모자", en: "Paper Boat Hat" },
      description: { ko: "파란 돛 끝에 작은 빨간 깃발을 세웠어요.", en: "A tiny red pennant flies above a folded blue sail." },
      model: "skiff.glb",
    },
    {
      id: "harbor-ring", slot: "hand", rarity: "common",
      name: { ko: "줄무늬 구명 튜브", en: "Striped Life Ring" },
      description: { ko: "금빛 밧줄을 둘러 물에 젖어도 잡기 쉬워요.", en: "A golden rope gives wet hands something to grip." },
      model: "ring.glb",
      scale: 0.82, offset: [0.085, 0, 0.105],
    },
    {
      id: "harbor-crab", slot: "buddy", rarity: "common",
      name: { ko: "모래알 꼬마 게", en: "Pebble Crab" },
      description: { ko: "모래알만 한 친구가 집게를 번쩍 들어 인사해요.", en: "This little crab raises both claws to say hello." },
      model: "crab.glb",
    },
    {
      id: "harbor-starfish", slot: "head", rarity: "common",
      name: { ko: "노을 불가사리 핀", en: "Sunset Starfish Clip" },
      description: { ko: "다섯 팔에 노란 볕이 한 점씩 맺혔어요.", en: "A dot of sunshine rests on each of its five arms." },
      model: "starfish.glb",
    },
    {
      id: "harbor-lantern", slot: "hand", rarity: "rare",
      name: { ko: "손안의 등대", en: "Pocket Lighthouse" },
      description: { ko: "항구를 비추던 빨간 지붕 등대가 한 손에 쏙 들어와요.", en: "The harbor’s red-roofed beacon fits in one hand." },
      model: "lantern.glb",
      offset: [0.04, 0, 0.045],
    },
    {
      id: "harbor-scallop", slot: "neck", rarity: "rare",
      name: { ko: "가리비 목걸이", en: "Scallop Necklace" },
      description: { ko: "산호빛 가리비를 작은 구슬 사이에 달았어요.", en: "A coral-colored scallop hangs between tiny beads." },
      model: "scallop.glb",
      offset: [0, 0.025, 0],
    },
    {
      id: "harbor-bottle", slot: "neck", rarity: "rare",
      name: { ko: "파도병 펜던트", en: "Bottled Surf Pendant" },
      description: { ko: "마개를 꼭 닫아 작은 파도 한 줄을 가뒀어요.", en: "A tight cork keeps a single wave inside." },
      model: "bottle.glb",
      offset: [0, 0.035, -0.012],
    },
    {
      id: "harbor-pirate", slot: "face", rarity: "rare",
      name: { ko: "해골 해적 안대", en: "Skull Eye Patch" },
      description: { ko: "한쪽 눈은 쉬어도 해골은 망을 봐요.", en: "Rest one eye and let the skull keep watch." },
      model: "pirate.glb",
    },
    {
      id: "harbor-creel", slot: "back", rarity: "rare",
      name: { ko: "낚싯대 등짐", en: "Rod & Creel" },
      description: { ko: "등에 멘 바구니 위로 빨간 찌가 대롱대롱 매달렸어요.", en: "A bobber dangles from the rod tucked into this woven creel." },
      model: "creel.glb",
    },
    {
      id: "harbor-gull", slot: "buddy", rarity: "rare",
      name: { ko: "빨간 스카프 갈매기", en: "Red Scarf Gull" },
      description: { ko: "바닷바람에도 빨간 스카프를 꼭 매고 다녀요.", en: "This gull ties its red scarf snug against the sea breeze." },
      model: "gull.glb",
    },
    {
      id: "harbor-pearl", slot: "neck", rarity: "epic",
      name: { ko: "보랏빛 진주 브로치", en: "Violet Pearl Brooch" },
      description: { ko: "보랏빛 조개가 품은 진주를 가슴에 달아요.", en: "Pin a pearl nestled in a violet shell to your chest." },
      model: "pearl.glb",
    },
    {
      id: "harbor-anchor", slot: "back", rarity: "epic",
      name: { ko: "황금 닻 배낭", en: "Golden Anchor Pack" },
      description: { ko: "빨간 덮개 아래에 묵직한 닻을 달았어요.", en: "A golden anchor hangs below a bright red flap." },
      model: "anchor.glb",
    },
    {
      id: "harbor-jelly", slot: "buddy", rarity: "epic",
      name: { ko: "달빛 해파리 친구", en: "Moonlight Jelly Pal" },
      description: { ko: "달빛을 머금은 보랏빛 해파리가 곁을 지켜요.", en: "A violet jelly drifts alongside you in the moonlight." },
      model: "jelly.glb",
    },
    {
      id: "harbor-mask", slot: "face", rarity: "epic",
      name: { ko: "바닷빛 잠수안경", en: "Lagoon Snorkel" },
      description: { ko: "노란 테 너머로 온 세상이 바닷빛이 돼요.", en: "The world turns ocean blue behind these yellow rims." },
      model: "mask.glb",
    },
    {
      id: "harbor-captain", slot: "head", rarity: "legendary",
      name: { ko: "큰바다 선장 모자", en: "High Seas Captain’s Cap" },
      description: { ko: "금빛 테를 두른 삼각모에 빨간 깃털을 꽂았어요.", en: "A red feather tops a gold-trimmed tricorn." },
      model: "captain.glb",
    },
    {
      id: "harbor-wake", slot: "trail", rarity: "legendary",
      name: { ko: "물결 발자취", en: "Foamy Wake" },
      description: { ko: "걸음마다 하얀 물거품을 얹은 두 줄의 파도가 남아요.", en: "Each step leaves a pair of waves tipped with white foam." },
      model: "wake.glb",
    },
  ],
} satisfies OutfitSet;
