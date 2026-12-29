import type { PropUnlocks } from "../contract.js";

export default {
  "balloon-goggles": {
    hint: { ko: "해바라기 농장으로 사령관을 데려와 열기구 1단계를 깨 보세요.", en: "Bring a Commodore to the sunflower farm and clear balloon stage 1." },
    unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 1 },
  },
  "balloon-scarf": {
    hint: { ko: "열기구 1단계에서 별등을 모두 모으고 호흡을 맞춰 금빛 해바라기에 내려앉으세요.", en: "In balloon stage 1, collect every star lantern, keep the rhythm and land on the golden sunflower." },
    unlock: { kind: "record", id: "challenge:sunflower-balloon:perfect", min: 1 },
  },
  "balloon-buddy": {
    hint: { ko: "사령관과 열기구를 타고 2단계를 깨 보세요.", en: "Fly the balloon with a Commodore and clear stage 2." },
    unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 2 },
  },
  "balloon-cape": {
    hint: { ko: "열기구 2단계에서 한 번도 부딪히지 않고 별등을 모두 모아 금빛 해바라기에 내려앉으세요.", en: "In balloon stage 2, take no hits, collect every star lantern and land on the golden sunflower." },
    unlock: { kind: "record", id: "challenge:sunflower-balloon:perfect", min: 2 },
  },
  "balloon-sun": {
    hint: { ko: "사령관과 열기구를 타고 마지막 3단계를 깨 보세요.", en: "Fly the balloon with a Commodore and clear the final stage." },
    unlock: { kind: "record", id: "challenge:sunflower-balloon", min: 3 },
  },
} satisfies PropUnlocks;
