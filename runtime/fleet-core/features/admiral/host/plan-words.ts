/** 입안 일지에 남기는 짧은 글. 바뀐 배를 부르는 이름은 호출자가 이미 풀어서 준다. */
export type PlanWord =
  | { readonly kind: "called" | "dropped" | "held" | "recalled" | "revised"; readonly name: string }
  | { readonly kind: "assigned"; readonly goal: string; readonly name: string }
  | { readonly kind: "later" | "sooner"; readonly goal: string; readonly wave: number }
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "aim" | "due" | "win" };

const MAX_WORDS = 3;
const MAX_NAME = 40;

/** 받침이 있으면 앞, 없으면 뒤의 조사를 붙인다. 한글이 아니면 마지막 글자를 읽는 소리로 가린다. */
function josa(word: string, closed: string, open: string): string {
  const last = [...word.replace(/[^\p{L}\p{N}]+$/u, "")].at(-1) ?? "";
  const code = last.charCodeAt(0);
  const hasFinal = code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : /[lmnr013678]/iu.test(last);
  return word + (hasFinal ? closed : open);
}

function clip(text: string): string {
  const chars = [...text];
  return chars.length > MAX_NAME ? `${chars.slice(0, MAX_NAME - 1).join("")}…` : text;
}

/** 목표는 “…한다”로 끝날 수도 있어 따옴표로 감싸고 조사를 붙인다. */
function quoted(goal: string): string {
  const text = clip(goal);
  return `“${text}”${josa(text, "을", "를").slice(text.length)}`;
}

function wordKo(word: PlanWord): string {
  switch (word.kind) {
    case "called": return `${josa(clip(word.name), "을", "를")} 불렀어요`;
    case "dropped": return `${josa(clip(word.name), "을", "를")} 내렸어요`;
    case "held": return `${josa(clip(word.name), "을", "를")} 보류했어요`;
    case "recalled": return `${josa(clip(word.name), "을", "를")} 다시 불렀어요`;
    case "revised": return `${clip(word.name)}의 할 일을 고쳤어요`;
    case "assigned": return `${quoted(word.goal)} ${clip(word.name)}에게 맡겼어요`;
    case "later": return `${quoted(word.goal)} ${word.wave}진으로 미뤘어요`;
    case "sooner": return `${quoted(word.goal)} ${word.wave}진으로 당겼어요`;
    case "named": return `작전 이름을 “${clip(word.name)}”로 정했어요`;
    case "aim": return "작전의 뜻을 고쳤어요";
    case "due": return "기한을 고쳤어요";
    case "win": return "성공 기준을 고쳤어요";
  }
}

function wordEn(word: PlanWord): string {
  switch (word.kind) {
    case "called": return `Called ${clip(word.name)}`;
    case "dropped": return `Stood down ${clip(word.name)}`;
    case "held": return `Held back ${clip(word.name)}`;
    case "recalled": return `Called ${clip(word.name)} back`;
    case "revised": return `Revised the work for ${clip(word.name)}`;
    case "assigned": return `Gave “${clip(word.goal)}” to ${clip(word.name)}`;
    case "later": return `Moved “${clip(word.goal)}” back to wave ${word.wave}`;
    case "sooner": return `Moved “${clip(word.goal)}” up to wave ${word.wave}`;
    case "named": return `Named the operation “${clip(word.name)}”`;
    case "aim": return "Revised the aim";
    case "due": return "Revised the deadline";
    case "win": return "Revised the measure of success";
  }
}

export function planMoveText(words: readonly PlanWord[], language: "en" | "ko"): string {
  const lines = [...new Set(words.map(language === "ko" ? wordKo : wordEn))];
  const more = lines.length - MAX_WORDS;
  return [...lines.slice(0, MAX_WORDS), ...(more > 0 ? [language === "ko" ? `외 ${more}건` : `and ${more} more`] : [])].join(" · ");
}

/** 사람이 방금 부른 배의 목표. 제독이 맡을 일을 적을 때까지만 선다. */
export function openGoal(language: "en" | "ko"): string {
  return language === "ko" ? "맡을 일을 정하는 중" : "Choosing a part";
}

/** 배 카드에서 사람이 사령관을 바꾸면 이유를 묻지 않는다. 빈 이유는 받지 않으므로 이 글로 채운다. */
export function personPickedWhy(language: "en" | "ko"): string {
  return language === "ko" ? "직접 고르셨어요" : "You picked them yourself";
}
