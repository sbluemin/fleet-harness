import type { ActivityLocalizedText } from "../activity-contract.js";

export const DRAGONBOAT_COPY = {
  name: { ko: "연꽃 용선 경주", en: "Lotus dragon boat race" },
  prompt: { ko: "용선 타기", en: "Board the dragon boat" },
  controls: {
    ko: "고리가 겹칠 때 Space로 북 치기 · A · D로 방향 잡기",
    en: "Space to drum when the rings meet · A · D to steer",
  },
  banner: { ko: "용선 경주 중 · 내릴 땐 Esc", en: "Racing · Esc to leave" },
  goal1: { ko: "일정한 북소리에 맞춰 두 배를 앞질러 연꽃문을 지나요", en: "Drum a steady beat and pass the lotus gate ahead of two boats" },
  goal2: { ko: "바뀌는 박자에 맞추며 연잎과 소용돌이를 피해 1위로 들어와요", en: "Follow the changing beat, dodge pads and whirlpools and finish first" },
  goal3: { ko: "안개 낀 밤, 좁은 물길에서 앞서간 유령 용선을 따라잡아요", en: "Catch the ghost dragon boat through a narrow channel in the night fog" },
  perfect: { ko: "놓친 박자 2번 이하, 한 번도 부딪히지 않기", en: "Miss 2 beats or fewer and never bump" },
  sync: { ko: "호흡", en: "Rhythm" },
  noCrew: { ko: "함께 산책하는 사령관이 곁에 있어야 노를 저을 수 있어요", en: "A Commodore walking with you needs to be beside you to row" },
  crewLeft: { ko: "사령관이 일하러 갔어요. 남은 사령관과 계속 저어요", en: "A Commodore left for work. The rest keep rowing" },
  crewGone: { ko: "사령관이 일하러 가서 나루로 돌아왔어요", en: "Your Commodore left for work, so the boat returned" },
  chase: { ko: "유령 용선을 따라잡아요", en: "Catch the ghost boat" },
  lastLap: { ko: "마지막 바퀴! 연꽃문으로", en: "Final lap! To the lotus gate" },
  place: { ko: "등수", en: "Place" },
  onBeat: { ko: "맞춘 박자", en: "On beat" },
  time: { ko: "기록", en: "Time" },
} satisfies Record<string, ActivityLocalizedText>;

export const GRADE_LABEL = {
  perfect: { ko: "딱!", en: "Yes!" },
  good: { ko: "좋아", en: "Good" },
  miss: { ko: "엇!", en: "Oops" },
} satisfies Record<string, ActivityLocalizedText>;

export const CREW_LINES = {
  ready: [{ ko: "노 잡았어요!", en: "Oars ready!" }, { ko: "북소리만 믿을게요", en: "I'll follow your drum" }],
  surge: [{ ko: "영차!", en: "Heave!" }, { ko: "으쌰!", en: "Pull!" }],
  miss: [{ ko: "어어, 엉켰어요!", en: "Whoa, tangled!" }, { ko: "박자가…!", en: "The beat…!" }],
  bump: [{ ko: "꽉 잡아요!", en: "Hold on!" }],
  win: [{ ko: "우리가 이겼어요!", en: "We won!" }],
  lose: [{ ko: "한 번 더 해요!", en: "One more go!" }],
} satisfies Record<string, readonly ActivityLocalizedText[]>;
