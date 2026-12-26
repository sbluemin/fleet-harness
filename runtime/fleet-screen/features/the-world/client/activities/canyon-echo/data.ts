import { gorgePoint } from "../../engine/regions/canyon/canyon-shape.js";
import type { WorldIconName, WorldIconTone } from "../../surfaces/world-icons.js";

export const CANYON_ECHO_ACTIVITY_ID = "canyon-echo" as const;
export const CANYON_ECHO_RECORD_PREFIX = "echo:" as const;

export interface CanyonEchoLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export type CanyonEchoSlug =
  | "bridge_span"
  | "falls_basin"
  | "stone_arch"
  | "west_overlook"
  | "pillar_ring"
  | "south_pillars";

export type CanyonEchoRecordId = `${typeof CANYON_ECHO_RECORD_PREFIX}${CanyonEchoSlug}`;

export type CanyonEchoShoutId = "yahoo" | "hello" | "wind" | "whistle";

export type CanyonEchoReverbCharacter =
  | "chasm"
  | "mist"
  | "cathedral"
  | "flute"
  | "ricochet"
  | "horn";

export interface CanyonEchoAcousticProfile {
  readonly character: CanyonEchoReverbCharacter;
  /** Seconds after the outgoing shout when each reflected echo arrives. */
  readonly tapDelaysSec: readonly number[];
  /** Relative pitch multiplier per reflected tap. */
  readonly pitchMultipliers: readonly number[];
  /** Relative amplitude per reflected tap (0..1). */
  readonly tapGains: readonly number[];
  /** Characteristic fundamental frequency (Hz) for the spot's resonance. */
  readonly baseFreqHz: number;
  /** 3D expanding sound-wave ring color in Three.js hex format. */
  readonly waveColorHex: number;
  /** Ring expansion speed in world units per second. */
  readonly ringSpeed: number;
  /** Total rings spawned per shout (primary + reflections). */
  readonly ringCount: number;
  /** Vertical drift (world units) as the sound wave rises into the canyon. */
  readonly verticalLift: number;
  /** Semantic icon tone for UI badges. */
  readonly tone: WorldIconTone;
}

export interface CanyonEchoReplyLine {
  readonly text: string;
  readonly delayMs: number;
  readonly strength: number;
}

export interface CanyonEchoShoutChoice {
  readonly id: CanyonEchoShoutId;
  readonly label: CanyonEchoLocalizedText;
  readonly shortLabel: CanyonEchoLocalizedText;
  readonly pitchShift: number;
}

export interface CanyonEchoSpotSpec {
  readonly id: string;
  readonly slug: CanyonEchoSlug;
  readonly recordId: CanyonEchoRecordId;
  readonly regionId: "canyon";
  readonly lx: number;
  readonly lz: number;
  readonly radius: number;
  readonly isHidden: boolean;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly name: CanyonEchoLocalizedText;
  readonly subtitle: CanyonEchoLocalizedText;
  readonly prompt: CanyonEchoLocalizedText;
  readonly hint: CanyonEchoLocalizedText;
  readonly acousticProfile: CanyonEchoAcousticProfile;
  renderEchoReplies(shoutId: CanyonEchoShoutId, locale?: string): readonly CanyonEchoReplyLine[];
}

export const SHOUT_CHOICES: readonly CanyonEchoShoutChoice[] = [
  {
    id: "yahoo",
    label: { ko: "야호—!", en: "Yahoo—!" },
    shortLabel: { ko: "야호", en: "Yahoo" },
    pitchShift: 1.0,
  },
  {
    id: "hello",
    label: { ko: "여보세요—!", en: "Hello out there—!" },
    shortLabel: { ko: "여보세요", en: "Hello" },
    pitchShift: 0.94,
  },
  {
    id: "wind",
    label: { ko: "바람아—!", en: "Hey wind—!" },
    shortLabel: { ko: "바람아", en: "Hey wind" },
    pitchShift: 1.08,
  },
  {
    id: "whistle",
    label: { ko: "휘이잇♪", en: "Whee-oo♪" },
    shortLabel: { ko: "휘파람", en: "Whistle" },
    pitchShift: 1.26,
  },
] as const;

export function pickCanyonEchoText(text: CanyonEchoLocalizedText, locale?: string): string {
  return locale?.toLowerCase().startsWith("en") ? text.en : text.ko;
}

function isEnglish(locale?: string): boolean {
  return Boolean(locale?.toLowerCase().startsWith("en"));
}

function buildReplies(
  lines: readonly string[],
  profile: CanyonEchoAcousticProfile,
): readonly CanyonEchoReplyLine[] {
  return lines.map((text, index) => ({
    text,
    delayMs: Math.round((profile.tapDelaysSec[index] ?? (index + 1) * 0.45) * 1000),
    strength: profile.tapGains[index] ?? Math.max(0.2, 0.78 - index * 0.2),
  }));
}

// Flat waterfall-facing shore ledge along the end of trailPath (y = BEACH_Y = 1.1, dry & clear of colliders).
const FALLS_BASIN_POINT = gorgePoint(-68, true, 3.4);

const BRIDGE_PROFILE: CanyonEchoAcousticProfile = {
  character: "chasm",
  tapDelaysSec: [0.58, 1.32, 2.24],
  pitchMultipliers: [0.97, 0.92, 0.86],
  tapGains: [0.76, 0.5, 0.28],
  baseFreqHz: 232,
  waveColorHex: 0xe8a86b,
  ringSpeed: 7.4,
  ringCount: 4,
  verticalLift: 1.4,
  tone: "amber",
};

const FALLS_PROFILE: CanyonEchoAcousticProfile = {
  character: "mist",
  tapDelaysSec: [0.34, 0.78, 1.34, 1.96],
  pitchMultipliers: [1.04, 1.09, 1.13, 1.06],
  tapGains: [0.68, 0.48, 0.34, 0.2],
  baseFreqHz: 330,
  waveColorHex: 0x79cbd1,
  ringSpeed: 5.8,
  ringCount: 5,
  verticalLift: 2.3,
  tone: "teal",
};

const ARCH_PROFILE: CanyonEchoAcousticProfile = {
  character: "cathedral",
  tapDelaysSec: [0.42, 0.98, 1.72],
  pitchMultipliers: [1.0, 1.5, 1.25],
  tapGains: [0.82, 0.58, 0.34],
  baseFreqHz: 294,
  waveColorHex: 0xe0b36c,
  ringSpeed: 6.2,
  ringCount: 4,
  verticalLift: 3.1,
  tone: "brass",
};

const OVERLOOK_PROFILE: CanyonEchoAcousticProfile = {
  character: "flute",
  tapDelaysSec: [0.46, 1.06, 1.82],
  pitchMultipliers: [1.18, 1.34, 1.5],
  tapGains: [0.64, 0.46, 0.26],
  baseFreqHz: 466,
  waveColorHex: 0x8dbce8,
  ringSpeed: 8.2,
  ringCount: 4,
  verticalLift: 3.6,
  tone: "cerulean",
};

const PILLAR_RING_PROFILE: CanyonEchoAcousticProfile = {
  character: "ricochet",
  tapDelaysSec: [0.16, 0.33, 0.52, 0.74, 0.99],
  pitchMultipliers: [1.06, 0.95, 1.14, 0.9, 1.08],
  tapGains: [0.74, 0.62, 0.5, 0.36, 0.22],
  baseFreqHz: 370,
  waveColorHex: 0xe28d76,
  ringSpeed: 6.6,
  ringCount: 6,
  verticalLift: 1.5,
  tone: "rose",
};

const SOUTH_PILLARS_PROFILE: CanyonEchoAcousticProfile = {
  character: "horn",
  tapDelaysSec: [0.64, 1.48, 2.42],
  pitchMultipliers: [0.82, 0.75, 0.68],
  tapGains: [0.8, 0.56, 0.32],
  baseFreqHz: 185,
  waveColorHex: 0xd99262,
  ringSpeed: 7.0,
  ringCount: 4,
  verticalLift: 2.0,
  tone: "warn",
};

export const CANYON_ECHO_SPOTS: readonly CanyonEchoSpotSpec[] = [
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:bridge_span`,
    slug: "bridge_span",
    recordId: "echo:bridge_span",
    regionId: "canyon",
    lx: 0,
    lz: 0,
    radius: 3.2,
    isHidden: false,
    icon: "soundOn",
    tone: "amber",
    name: { ko: "현수교 한가운데", en: "Center of the Suspension Bridge" },
    subtitle: { ko: "깊은 협곡의 삼중 메아리", en: "Deep chasm triple bounce" },
    prompt: { ko: "협곡 아래로 외쳐보기", en: "Shout into the chasm" },
    hint: {
      ko: "남북 고원을 잇는 나무 현수교의 가장 낮게 처진 한가운데.",
      en: "The lowest midpoint of the wooden suspension bridge spanning the gorge.",
    },
    acousticProfile: BRIDGE_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Ya-hooo…", "…hooo-ooo…", "……ooo…"],
            hello: ["Hel-looo out there…", "…out there…", "……there…"],
            wind: ["Hey wiiind…", "…wiiind…", "……ind…"],
            whistle: ["Whee-ooo♪", "…ee-ooo…", "……oo…"],
          }
        : {
            yahoo: ["야호—오—…", "…호—오—…", "……오—…"],
            hello: ["여보세요—오—…", "…세요—오—…", "……오—…"],
            wind: ["바람아—아—…", "…람아—아—…", "……아—…"],
            whistle: ["휘이잇—♪", "…이잇—…", "……잇—…"],
          };
      return buildReplies(map[shoutId], BRIDGE_PROFILE);
    },
  },
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:falls_basin`,
    slug: "falls_basin",
    recordId: "echo:falls_basin",
    regionId: "canyon",
    lx: Number(FALLS_BASIN_POINT.x.toFixed(2)),
    lz: Number(FALLS_BASIN_POINT.z.toFixed(2)),
    radius: 3.4,
    isHidden: false,
    icon: "rain",
    tone: "teal",
    name: { ko: "붉은 폭포 물가", en: "Red Falls Basin Shore" },
    subtitle: { ko: "물보라에 흩어지는 잔향", en: "Misty cascading shimmer" },
    prompt: { ko: "폭포 물보라에 외치기", en: "Call across the waterfall spray" },
    hint: {
      ko: "남쪽 선반길을 끝까지 내려가면 폭포를 정면으로 마주하는 물가.",
      en: "Follow the southern cliff shelf all the way down to the shore facing the falls.",
    },
    acousticProfile: FALLS_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Yahoo—shhh…", "…hoo-shimmer…", "…oo-mist…", "……shh…"],
            hello: ["Hello—shhh…", "…lo-through-spray…", "…out there…", "……shh…"],
            wind: ["Hey wind—shhh…", "…wind-and-mist…", "…iiind…", "……shh…"],
            whistle: ["Whee-oo♪~", "…ee-sparkle…", "…oo-drip…", "……shh…"],
          }
        : {
            yahoo: ["야호—쏴아…", "…호오—물보라…", "…오—찰랑…", "……쏴아…"],
            hello: ["여보세요—쏴아…", "…세요—물안개…", "…요—찰랑…", "……쏴아…"],
            wind: ["바람아—쏴아…", "…람아—물보라…", "…아—찰랑…", "……쏴아…"],
            whistle: ["휘이잇—♪쏴아…", "…이잇—반짝…", "…잇—찰랑…", "……쏴아…"],
          };
      return buildReplies(map[shoutId], FALLS_PROFILE);
    },
  },
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:stone_arch`,
    slug: "stone_arch",
    recordId: "echo:stone_arch",
    regionId: "canyon",
    lx: 28,
    lz: 61,
    radius: 3.8,
    isHidden: false,
    icon: "music",
    tone: "brass",
    name: { ko: "남쪽 고원 돌문 아치", en: "Southern Stone Arch" },
    subtitle: { ko: "거대한 석문 아래 화음 울림", en: "Vaulted cathedral harmonic ring" },
    prompt: { ko: "돌문 아래서 울려보기", en: "Sing beneath the stone arch" },
    hint: {
      ko: "남쪽 고원 흙길이 커다란 붉은 돌문 아래를 지나는 자리.",
      en: "Where the southern plateau trail passes directly beneath the towering red stone arch.",
    },
    acousticProfile: ARCH_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Ya-hooo~ ♪", "…hooo—(5th ring)…", "……ooo—(warm chord)…"],
            hello: ["Hel-looo~ ♪", "…looo—(vaulted)…", "……ooo—(humming)…"],
            wind: ["Hey wiiind~ ♪", "…wiiind—(resonant)…", "……iiind—(softly)…"],
            whistle: ["Whee-ooo~ ♪♪", "…ee-ooo—(chime)…", "……ooo—(bell)…"],
          }
        : {
            yahoo: ["야호—웅—♪", "…호오—(화음 울림)…", "……오—(잔잔한 여운)…"],
            hello: ["여보세요—웅—♪", "…세요—(둥근 울림)…", "……요—(깊은 여운)…"],
            wind: ["바람아—웅—♪", "…람아—(높은 화음)…", "……아—(맑은 여운)…"],
            whistle: ["휘이잇—♪♪", "…이잇—(종소리처럼)…", "……잇—(은은한 여운)…"],
          };
      return buildReplies(map[shoutId], ARCH_PROFILE);
    },
  },
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:west_overlook`,
    slug: "west_overlook",
    recordId: "echo:west_overlook",
    regionId: "canyon",
    lx: -40,
    lz: -17,
    radius: 3.2,
    isHidden: true,
    icon: "weather",
    tone: "cerulean",
    name: { ko: "서쪽 벼랑 끝", en: "Western Cliff Overlook" },
    subtitle: { ko: "숨은 자리 · 바람 피리 메아리", en: "Hidden spot · Airy wind-flute echo" },
    prompt: { ko: "벼랑 바람에 실어 외치기", en: "Send a call on the cliff draft" },
    hint: {
      ko: "북쪽 고원에서 다리 대신 서쪽 흙길을 따라 등불이 선 벼랑 끝까지 걸어가 보자.",
      en: "From the northern plateau, turn west instead of crossing the bridge and follow the dirt path to the lantern at the cliff edge.",
    },
    acousticProfile: OVERLOOK_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Ya-hooo-wheee…", "…hooo-flute…", "……eee~"],
            hello: ["Hello—wheee…", "…out there—fwoo…", "……eee~"],
            wind: ["Hey wind—fwooo♪", "…wiiind—soaring…", "……ooo~"],
            whistle: ["Whee-oo—fweee♪", "…ee-higher♪", "……iii~"],
          }
        : {
            yahoo: ["야호—휘이—…", "…호—피리처럼—…", "……이이~"],
            hello: ["여보세요—휘이—…", "…세요—바람결에—…", "……이이~"],
            wind: ["바람아—휘이이♪", "…람아—솟아올라—…", "……이이~"],
            whistle: ["휘이잇—휘유♪", "…이잇—더 높게♪", "……이이~"],
          };
      return buildReplies(map[shoutId], OVERLOOK_PROFILE);
    },
  },
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:pillar_ring`,
    slug: "pillar_ring",
    recordId: "echo:pillar_ring",
    regionId: "canyon",
    lx: 20,
    lz: -31,
    radius: 3.2,
    isHidden: true,
    icon: "sparkle",
    tone: "rose",
    name: { ko: "무너진 돌기둥 고리", en: "Ruined Pillar Ring" },
    subtitle: { ko: "숨은 자리 · 다섯 번 튀는 핑퐁 메아리", en: "Hidden spot · 5-tap stone ricochet" },
    prompt: { ko: "돌기둥 사이로 외쳐보기", en: "Bounce a shout off the pillars" },
    hint: {
      ko: "북쪽 다리 갈림길에서 동쪽으로 벗어나면 다섯 개의 무너진 돌기둥이 고리를 이룬다.",
      en: "Step east off the northern bridge approach where five broken stone pillars form a quiet circle.",
    },
    acousticProfile: PILLAR_RING_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Yahoo!", "hoo!", "ya-hoo!", "hoo!", "oo!"],
            hello: ["Hello!", "lo!", "there!", "lo!", "o!"],
            wind: ["Wind!", "hey!", "wind!", "ind!", "d!"],
            whistle: ["Whee!", "oo!", "whee!", "oo!", "♪!"],
          }
        : {
            yahoo: ["야호!", "호!", "야호!", "호!", "오!"],
            hello: ["여보!", "세요!", "세요!", "요!", "오!"],
            wind: ["바람!", "아!", "바람!", "아!", "아!"],
            whistle: ["휘잇!", "잇!", "휘잇!", "잇!", "♪!"],
          };
      return buildReplies(map[shoutId], PILLAR_RING_PROFILE);
    },
  },
  {
    id: `${CANYON_ECHO_ACTIVITY_ID}:south_pillars`,
    slug: "south_pillars",
    recordId: "echo:south_pillars",
    regionId: "canyon",
    lx: 35,
    lz: 75,
    radius: 3.4,
    isHidden: true,
    icon: "compass",
    tone: "warn",
    name: { ko: "돌문 너머 붉은 반향터", en: "Red Echo Terrace Beyond the Arch" },
    subtitle: { ko: "숨은 자리 · 먼 절벽의 뿔피리 답가", en: "Hidden spot · Warm canyon-horn answer" },
    prompt: { ko: "먼 붉은 절벽을 향해 외치기", en: "Call toward the far red cliffs" },
    hint: {
      ko: "남쪽 돌문을 지나 흙길이 끝나는 곳, 세 돌기둥과 등불이 지키는 너른 반향터.",
      en: "Continue past the southern stone arch to the end of the trail, beside the lantern and three weathered pillars.",
    },
    acousticProfile: SOUTH_PILLARS_PROFILE,
    renderEchoReplies(shoutId, locale) {
      const en = isEnglish(locale);
      const map: Record<CanyonEchoShoutId, readonly string[]> = en
        ? {
            yahoo: ["Yaaa-hooo—(low horn)…", "…hooo—(rolling far)…", "……ooo—(warm rumble)…"],
            hello: ["Hellooo—(deep answer)…", "…out there—(far wall)…", "……there—(warm hum)…"],
            wind: ["Wiiind—(canyon horn)…", "…wiiind—(sweeping low)…", "……ind—(steady)…"],
            whistle: ["Whee-ooo—(brass glow)…", "…ooo—(deep resonance)…", "……oo—(fading low)…"],
          }
        : {
            yahoo: ["야호—우우웅…", "…호오—(멀리서 답하듯)…", "……우웅—(따뜻한 울림)…"],
            hello: ["여보세요—우우웅…", "…세요—(붉은 절벽 너머)…", "……우웅—(낮은 대답)…"],
            wind: ["바람아—우우웅…", "…람아—(뿔피리처럼)…", "……우웅—(길게 번지는)…"],
            whistle: ["휘이잇—우우웅♪", "…이잇—(묵직한 화답)…", "……우웅—(잔잔히)…"],
          };
      return buildReplies(map[shoutId], SOUTH_PILLARS_PROFILE);
    },
  },
] as const;

export function isEchoSpotDiscovered(
  records: Readonly<Record<string, number>> | undefined,
  slug: CanyonEchoSlug,
): boolean {
  if (!records) return false;
  const key: CanyonEchoRecordId = `${CANYON_ECHO_RECORD_PREFIX}${slug}`;
  return Object.hasOwn(records, key) && (records[key] ?? 0) > 0;
}

export function countDiscoveredEchoSpots(
  records: Readonly<Record<string, number>> | undefined,
): number {
  if (!records) return 0;
  let count = 0;
  for (const spot of CANYON_ECHO_SPOTS) {
    if (isEchoSpotDiscovered(records, spot.slug)) count += 1;
  }
  return count;
}

export function getEchoDiscoveryOp(slug: CanyonEchoSlug): {
  readonly id: CanyonEchoRecordId;
  readonly mode: "set";
  readonly value: 1;
} {
  return {
    id: `${CANYON_ECHO_RECORD_PREFIX}${slug}`,
    mode: "set",
    value: 1,
  };
}

export function getCanyonEchoSpotBySlug(slug: string): CanyonEchoSpotSpec | undefined {
  return CANYON_ECHO_SPOTS.find((spot) => spot.slug === slug);
}

export function getCanyonEchoSpotById(spotId: string): CanyonEchoSpotSpec | undefined {
  return CANYON_ECHO_SPOTS.find((spot) => spot.id === spotId || spot.slug === spotId);
}
