import type { ConsoleLocale } from "@fleet-console/i18n";

/** 시작 온보딩의 문구. 한국어는 승인된 시안 그대로다. 줄바꿈은 말풍선의 줄이다. */
export interface StartCopy {
  readonly title: string;
  readonly later: string;
  readonly resume: string;
  readonly greet: string;
  readonly start: string;
  readonly pick: string;
  readonly pickNote: string;
  readonly installing: (name: string) => string;
  readonly signIn: (name: string) => string;
  readonly signInAction: string;
  readonly signInAgain: string;
  readonly waiting: string;
  readonly code: string;
  readonly otherAi: string;
  readonly retry: string;
  readonly installFailed: string;
  readonly signInFailed: string;
  readonly unusable: (name: string) => string;
  readonly unusableNote: string;
  readonly checkAgain: string;
  readonly unanswered: (name: string | null) => string;
  readonly repick: string;
  readonly repickFailed: string;
  readonly connected: string;
  readonly already: (name: string) => string;
  readonly call: string;
  readonly face: string;
  readonly suits: string;
  readonly nameless: string;
  readonly named: string;
  readonly namePlaceholder: string;
  readonly nameTag: string;
  readonly together: string;
  readonly createFailed: string;
  readonly hello: (name: string) => string;
  readonly folder: string;
  readonly askPlaceholder: string;
  readonly askLabel: string;
  readonly send: string;
  readonly sendFailed: string;
  readonly modelFailed: (name: string) => string;
  /** 첫 예시만 폴더를 묻는다. */
  readonly examples: readonly [string, string, string];
}

const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;

/** 이름 끝의 받침에 맞춘 「-이에요/-예요」. 한글이 아니면 「-입니다」다. */
function introduce(name: string): string {
  const code = name.trim().charCodeAt(name.trim().length - 1);
  if (!(code >= HANGUL_FIRST && code <= HANGUL_LAST)) return `${name}입니다`;
  return (code - HANGUL_FIRST) % 28 > 0 ? `${name}이에요` : `${name}예요`;
}

const KO: StartCopy = {
  title: "플릿 시작하기",
  later: "나중에",
  resume: "준비 이어서 하기",
  greet: "어서 오세요, 제독이에요.\n일할 준비를 같이 해 볼까요?",
  start: "시작하기",
  pick: "먼저 제가 쓸 AI를\n하나만 골라 주세요.",
  pickNote: "하나면 충분해요. 나머지는 나중에 연결할 수 있어요.",
  installing: (name) => `${name}, 좋아요.\n금방 들여놓을게요.`,
  signIn: (name) => `이제 ${name}에\n로그인해 주세요.`,
  signInAction: "브라우저에서 로그인",
  signInAgain: "로그인 페이지 다시 열기",
  waiting: "브라우저에서 승인하면 바로 이어져요",
  code: "브라우저에 나온 코드",
  otherAi: "다른 AI 고르기",
  retry: "다시 시도",
  installFailed: "설치가 잘 안 됐어요.\n다시 해 볼까요?",
  signInFailed: "로그인이 끝나지 않았어요.\n다시 해 볼까요?",
  unusable: (name) => `${name}에 로그인돼 있지만\n이 계정으로는 쓸 수 없대요.`,
  unusableNote: "공급자 페이지에서 계정을 확인하거나 다른 AI를 골라 주세요.",
  checkAgain: "다시 확인",
  unanswered: (name) => `${name ? `${name}에서 ` : ""}답장을 받지 못했어요. 보낸 부탁은 그대로 있어요.`,
  repick: "다른 AI로 다시 해 볼게요.\n하나 골라 주세요.",
  repickFailed: "부탁을 다시 보내지 못했어요.\n다른 AI를 골라 볼까요?",
  connected: "연결됐어요. 힘이 나네요!",
  already: (name) => `${name}에 이미 로그인돼 있네요.\n바로 다음으로 갈게요.`,
  call: "함께 일할 첫 사령관을 부를게요.\n이름을 지어 주세요.",
  face: "얼굴도 마음에 드는 걸로\n골라 보세요.",
  suits: "잘 어울려요!",
  nameless: "반가운 얼굴이네요.\n이름은 뭐라고 할까요?",
  named: "좋은 이름이에요.\n얼굴도 골라 보세요.",
  namePlaceholder: "사령관 이름",
  nameTag: "이름",
  together: "함께하기",
  createFailed: "사령관을 만들지 못했어요. 다시 시도해 주세요.",
  hello: (name) => `반가워요, ${introduce(name)}.\n무엇부터 할까요?`,
  folder: "좋아요.\n어느 폴더를 볼까요?",
  askPlaceholder: "직접 써도 돼요",
  askLabel: "사령관에게 부탁하기",
  send: "보내기",
  sendFailed: "부탁을 보내지 못했어요. 다시 시도해 주세요.",
  modelFailed: (name) => `${name} 모델을 아직 읽지 못했어요. 잠시 뒤 다시 보내 주세요.`,
  examples: ["내 프로젝트 살펴봐 줘", "오늘 할 일 정리하는 거 도와줘", "넌 뭘 할 수 있어?"],
};

const EN: StartCopy = {
  title: "Get started with Fleet",
  later: "Later",
  resume: "Continue setup",
  greet: "Welcome. I'm your Admiral.\nShall we get you ready to work?",
  start: "Get started",
  pick: "First, pick one AI\nfor me to think with.",
  pickNote: "One is enough. You can connect the others later.",
  installing: (name) => `${name} it is.\nThis won't take long.`,
  signIn: (name) => `Now sign in\nto ${name}.`,
  signInAction: "Sign in with your browser",
  signInAgain: "Open the sign-in page again",
  waiting: "Approve it in your browser and we'll carry on",
  code: "Code from your browser",
  otherAi: "Pick another AI",
  retry: "Try again",
  installFailed: "The install didn't work out.\nShall we try again?",
  signInFailed: "Sign-in didn't finish.\nShall we try again?",
  unusable: (name) => `You're signed in to ${name},\nbut this account can't use it.`,
  unusableNote: "Check the account on the provider's site, or pick another AI.",
  checkAgain: "Check again",
  unanswered: (name) => `No reply${name ? ` from ${name}` : ""} yet. Your request is still here.`,
  repick: "Let's try another AI.\nPick one for me.",
  repickFailed: "Couldn't send the request again.\nShall we pick another AI?",
  connected: "Connected. I feel stronger already!",
  already: (name) => `You're already signed in to ${name}.\nOn to the next step.`,
  call: "Let's call your first Commodore.\nWhat's their name?",
  face: "Now pick a face\nyou like.",
  suits: "That suits them!",
  nameless: "What a friendly face.\nWhat shall we call them?",
  named: "That's a good name.\nPick a face, too.",
  namePlaceholder: "Commodore name",
  nameTag: "Name",
  together: "Team up",
  createFailed: "Couldn't create the Commodore. Try again.",
  hello: (name) => `Nice to meet you, I'm ${name}.\nWhere shall we start?`,
  folder: "Sure.\nWhich folder should I look at?",
  askPlaceholder: "Or write your own",
  askLabel: "Ask your Commodore",
  send: "Send",
  sendFailed: "Couldn't send your request. Try again.",
  modelFailed: (name) => `Couldn't read the ${name} models yet. Send it again in a moment.`,
  examples: ["Take a look at my project", "Help me plan today's work", "What can you do?"],
};

export function startCopy(locale: ConsoleLocale | undefined): StartCopy {
  return locale === "ko" ? KO : EN;
}
