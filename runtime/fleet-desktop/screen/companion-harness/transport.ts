import { ADMIRAL_API_PATHS, ADMIRAL_CHANNEL, EMPTY_ADMIRAL_RUN_TOTALS, type AdmiralRunStatus, type AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { AVATARS_API_PATH, DEFAULT_AVATAR_FUZZ, type WorldAdmiralHat } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { THE_WORLD_STATE_PATH } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import type { CompanionHostTransport } from "@fleet-console/screen/companion";
import type { SocketLike } from "@fleet-console/screen/slots";

export const HARNESS_HOME_CONNECTION_ID = "companion-harness-local";
/** 바탕화면에 꺼내 보는 사령관. */
export const HARNESS_COMMODORE = { id: "haemu", name: "해무" } as const;

export type HarnessReply = "long" | "short" | "list" | "fence" | "table";
/** 답 말풍선이 그리는 꾸밈. `list`와 `fence`는 바로잡은 말이 목록이나 코드 가운데에 끼어들지 않는지 본다. */
export const HARNESS_REPLIES: Readonly<Record<HarnessReply, string>> = {
  short: "결제 오류는 **중복 호출** 때문이었어요. `idempotencyKey`를 넣어 고쳤습니다.",
  long: [
    "결제 오류의 원인을 찾아 **고쳤어요**. 자세한 내용은 [PR #4099](https://github.com/example/app/pull/4099)에 있습니다.",
    "## 바뀐 것",
    "- **중복 결제**: 같은 주문을 두 번 보내도 한 번만 결제합니다\n- *안내 문구*: 실패하면 `다시 시도` 단추를 보여 줍니다\n  - 모바일에서도 같습니다\n- ~~임시 우회~~는 걷어 냈어요",
    "```ts\nconst key = order.idempotencyKey ?? crypto.randomUUID();\nawait pay(order, { key, retry: 2, timeoutMs: 5_000 });\n```",
    "| 항목 | 전 | 후 |\n|---|---|---|\n| 중복 결제 | 3건 | 0건 |\n| 실패 안내 | 없음 | 있음 |",
    "> 배포는 아직 하지 않았어요.",
    "1. 스테이징에서 하루 지켜봅니다\n2. 문제가 없으면 배포합니다",
    "```openui-lang\nroot = Card(\"배포할까요?\", [ask])\nask = Actions([Button(\"이대로 진행\", @ToAssistant(\"이대로 진행해 주세요\"))])\n```",
  ].join("\n\n"),
  list: "1. 결제는 **한 번만** 됩니다\n\n2. 실패하면 안내가 나옵니다\n\n3. 기록은 `logs/`에 남습니다\n\n배포는 내일 합니다.",
  table: [
    "| 항목 | 전 | 후 | 메모 |\n|---|---|---|---|\n| 중복 결제 | 3건 | 없음 | runtime/fleet-core/features/payments/idempotency.ts |\n| 실패 안내 | 없음 | 있음 | 모바일에서도 같습니다 |",
    "| 이름 | 월 | 화 | 수 | 목 | 금 | 담당자 |\n|---|---|---|---|---|---|---|\n| 보리 | 있음 | 없음 | 있음 | 없음 | 있음 | 해무 |",
  ].join("\n\n"),
  fence: "```ts\nconst first = 1;\n\nconst second = 2;\n```\n\n두 값을 **따로** 둡니다.",
};
const isHome = (connectionId: string): boolean => connectionId === HARNESS_HOME_CONNECTION_ID;

/** `direct`는 사람이 직접 시킨 일만, `many`는 승인 3·질문 5·검토 4. 다른 서버가 있으면 질문 둘은 그쪽에서 온다. */
export type HarnessNotices = "none" | "direct" | "many";

export interface HarnessTransportController {
  readonly transport: CompanionHostTransport;
  /** null이면 제독을 제공하지 않는 구버전 홈 서버로 응답한다. */
  setAdmiral(state: AdmiralStarState | null): void;
  setAdmiralHat(hat: WorldAdmiralHat): void;
  setNotices(preset: HarnessNotices): void;
  /** 맡긴 일 하나를 새로 끝낸다. 나머지는 하는 중이다. */
  finishWork(status: "completed" | "failed"): void;
  /** 끝난 답 하나를 곁에 띄운다. `fixes`는 첫 답에서 바로잡은 말의 수다. */
  reply(who: "admiral" | "commodore", text: string, fixes?: number): void;
  closeStreams(): void;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

const ask = (id: string, text: string) => ({
  id, at: 2, reason: text, objectiveId: null, questions: [{ id: "q", text, multiSelect: false, options: [] }],
});
const OWNERS = [["bori", "보리"], ["haemu", "해무"]] as const;
const FINISHED = [
  ["결제 오류 정리", "중복 결제 원인을 고치고 [PR #12](https://example.test/12)를 열었어요"],
  ["모바일 결제 화면의 접근성 점검과 오류 문구 정리", "- 화면 읽기 순서와 **버튼 이름**을 고쳤어요\n- 남은 문구는 표로 정리했어요"],
  ["주간 보고 양식", "## 결과\n| 파일 | 상태 |\n|---|---|\n| 보고.md | 새로 만듦 |"],
] as const;
const REVIEWS = ["결제 오류 원인 정리", "검색 화면 개선", "로그인 화면 점검", "주간 보고 양식"];

/** 홈 서버만 제독을 바꾼다. 다른 연결의 제독은 늘 일하는 중이어서, 바탕화면에 나오면 바로 드러난다. */
export function createHarnessTransport(): HarnessTransportController {
  const sockets = new Set<{ readonly connectionId: string; readonly socket: SocketLike }>();
  let star: AdmiralStarState | null = "idle";
  let hat: WorldAdmiralHat = "admiral";
  let notices: HarnessNotices = "none";
  let finished = 0;
  let seq = 0;

  const snapshot = (connectionId: string) => {
    const state = connectionId === HARNESS_HOME_CONNECTION_ID ? star ?? "idle" : "working";
    return {
      star: { state },
      run: { phase: state === "working" ? "turn" : "idle", totals: EMPTY_ADMIRAL_RUN_TOTALS } satisfies AdmiralRunStatus,
      style: { tone: "amber", hat, cape: "starlight", trail: "stardust" },
      delegations: notices === "many"
        ? isHome(connectionId)
          ? [{ id: "docs", commodoreId: "bori", commodoreAlias: "포말", updatedAt: 1, status: "waiting_input", openAsks: [ask("reader", "안내문은 누가 읽나요?"), ask("tone", "말투는 어떻게 할까요?")] }]
          : [{ id: "deploy", commodoreId: "lab", commodoreAlias: "보리", updatedAt: 0, status: "waiting_input", openAsks: [ask("tests", "배포 전 테스트를 돌릴까요?"), ask("window", "언제 배포할까요?")] }]
        : state === "attention"
          ? [{ id: "demo", commodoreId: "demo-commodore", openAsks: [{ id: "demo-ask" }] }]
          : [],
      approvals: notices === "many" && isHome(connectionId)
        ? [{ id: "launch", at: 2, title: "검색 화면 개선", description: "", emoji: "⚡", items: OWNERS.map(([commodoreId, alias]) => ({ commodoreId, alias, request: "" })) }]
        : [],
    };
  };
  const push = (event: string, payload: unknown): void => {
    for (const { connectionId, socket } of sockets) {
      if (connectionId === HARNESS_HOME_CONNECTION_ID) socket.onmessage?.({ data: encodeConsoleEventFrame(event, payload) });
    }
  };
  const approvals = () => ({
    requests: notices === "many" ? [
      { id: "computer", type: "computer.use", status: "pending", createdAt: 1, expiresAt: Date.now() + 192_000, payload: { objectiveId: "review-2" } },
      { id: "description", type: "commodore.description", status: "pending", createdAt: 1, payload: { targetId: "bori", text: "" } },
    ] : [],
  });
  const directAsks = () => ({
    haemu: notices === "none" ? [] : notices === "direct" ? [ask("scope", "배포 전 점검 범위를 정해 주세요")]
      : [ask("scope", "배포 전 점검 범위를 정해 주세요"), ...(sharedServers() ? [] : [ask("tests", "배포 전 테스트를 돌릴까요?"), ask("window", "언제 배포할까요?")])],
  });
  const reviews = () => REVIEWS.slice(0, notices === "many" ? 4 : notices === "direct" ? 1 : 0).map((title, index) => ({
    id: `review-${index}`, commodoreId: "haemu", title, awaitingReview: true, done: null, removed: false, archived: false,
    personHolds: [{ target: "review", reason: "모든 임무가 끝났어요", at: index }],
  }));
  const sharedServers = (): boolean => [...sockets].some(({ connectionId }) => !isHome(connectionId));
  const pushState = (): void => push(ADMIRAL_CHANNEL, { op: "state", state: snapshot(HARNESS_HOME_CONNECTION_ID) });

  return {
    transport: {
      async request(connectionId, contractPath, init) {
        if (contractPath === "/api/v1/settings/global") {
          const admiral = connectionId !== HARNESS_HOME_CONNECTION_ID || star !== null;
          return jsonResponse({ avatarFuzz: DEFAULT_AVATAR_FUZZ, experiments: { admiral } });
        }
        if (contractPath === ADMIRAL_API_PATHS.state) return jsonResponse(snapshot(connectionId));
        if (!isHome(connectionId)) return jsonResponse({ commodores: [] });
        const { commodoreId } = JSON.parse(String(init?.body ?? "{}")) as { commodoreId?: string };
        if (contractPath === "/api/v1/commodore/list") {
          return jsonResponse({ commodores: OWNERS.map(([id, alias]) => ({ commodoreId: id, alias, label: alias, run: { phase: "idle" } })) });
        }
        if (contractPath === AVATARS_API_PATH) return jsonResponse({ avatars: {} });
        if (contractPath === THE_WORLD_STATE_PATH) return jsonResponse({ state: {} });
        if (contractPath === "/api/v1/commodore/state") {
          return jsonResponse({ state: { asks: commodoreId === "haemu" ? directAsks().haemu : [] } });
        }
        if (contractPath === "/api/v1/objectives/state") {
          return jsonResponse({ objectives: commodoreId === "haemu" ? reviews() : [] });
        }
        return jsonResponse({ error: `Unhandled harness contract path: ${contractPath}` }, 404);
      },
      async openEventsSocket(connectionId) {
        let readyState: SocketLike["readyState"] = 1;
        const socket: SocketLike = {
          get readyState() {
            return readyState;
          },
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close(code = 1000, reason = "") {
            if (readyState === 3) return;
            readyState = 3;
            sockets.delete(entry);
            socket.onclose?.({ code, reason });
          },
        };
        const entry = { connectionId, socket };
        sockets.add(entry);
        setTimeout(() => {
          if (isHome(connectionId)) socket.onmessage?.({ data: encodeConsoleEventFrame(APPROVAL_CHANNEL, approvals()) });
        });
        return socket;
      },
    },
    setAdmiral(next) {
      const toggled = (star === null) !== (next === null);
      star = next;
      if (toggled) push("settings:experiments", { experiments: { admiral: next !== null } });
      if (next !== null) pushState();
    },
    setAdmiralHat(next) {
      hat = next;
      if (star !== null) pushState();
    },
    setNotices(next) {
      notices = next;
      // 앱에서처럼 끊겼다 다시 붙으며 전체를 새로 읽는다.
      for (const { socket } of [...sockets]) socket.close(1006);
    },
    finishWork(status) {
      const [objectiveTitle, summary] = FINISHED[finished++ % FINISHED.length]!;
      const now = Date.now();
      push(ADMIRAL_CHANNEL, {
        op: "delegation",
        delegation: {
          id: `finished-${finished}`, taskId: "work", commodoreId: "bori", commodoreAlias: "보리", request: "", objectiveTitle, status,
          needsAttention: status === "failed", summary, createdAt: now, updatedAt: now, completedAt: now,
        },
        star: { state: status === "failed" ? "attention" : star ?? "idle" },
      });
    },
    reply(who, text, fixes = 0) {
      const at = Date.now();
      const turnId = `reply-${seq += 1}`;
      const entry = { seq, at, kind: "text", turnId, text };
      if (who === "admiral") {
        const answer = { questionIds: [], asked: [], fixes: Array.from({ length: fixes }, () => ({ before: "", after: "" })) };
        push(ADMIRAL_CHANNEL, { op: "transcript", entry: { ...entry, answer } });
        return;
      }
      push(COMMODORE_CHANNEL, { commodoreId: HARNESS_COMMODORE.id, op: "transcript", entry });
      push(COMMODORE_CHANNEL, { commodoreId: HARNESS_COMMODORE.id, op: "transcript", entry: { seq: seq += 1, at, kind: "result", turnId, outcome: "ok" } });
    },
    closeStreams() {
      for (const { socket } of [...sockets]) socket.close(1006);
    },
  };
}
