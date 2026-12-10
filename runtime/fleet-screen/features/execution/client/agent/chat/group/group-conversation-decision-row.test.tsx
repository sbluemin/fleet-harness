// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { bindViewModeLayoutPolicy } from "../../../../../../core/client/src/integration/view-mode-store.js";
import type { ConversationSpeaker } from "../../../../shared/conversation/types.js";
import { GroupConversation, type ConversationLogSnapshot } from "./group-conversation.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const COMMODORE: ConversationSpeaker = { kind: "commodore", name: "사령관", commodoreId: "comm-1" };

const snapshot: ConversationLogSnapshot = {
  rootObjectiveId: "obj-root",
  entries: [{ kind: "message", id: "m-1", at: 1_700_000_000_000, objectiveId: "obj-root", speaker: COMMODORE, text: "응답", streaming: false }],
  participants: [{ speaker: COMMODORE, activity: "idle" }],
  working: [],
  decision: null,
  holds: [],
  preview: null,
  loading: false,
  truncated: false,
  unavailableObjectiveIds: [],
};

const decision = {
  line: <div className="commodore-decision-line">결정 줄</div>,
  card: <div className="commodore-decision-detail">상세</div>,
};

// 결정 묶음이 데스크톱 입력창 위 줄 가운데 칸에 서는 동안만 대화 칸이 표식을 단다 — 그동안 기록은 독 뒤로 흐르지 않고 독 윗선에서 끝나며,
// 위로 읽어도 결정 묶음은 선다(group-chat.css `data-decision-row`·`.has-decision`). 폰과 결정 없는 대화는 지금 배치 그대로다.
describe("GroupConversation decision row marker", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function mount(layout: "wide" | "compact", withDecision: boolean): HTMLElement {
    cleanups.push(bindViewModeLayoutPolicy(layout));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    act(() => {
      root.render(
        <GroupConversation
          snapshot={snapshot}
          language="ko"
          composer={<textarea aria-label="입력" />}
          inlineWorking
          composerLead={<span className="settings-chips">설정</span>}
          decision={withDecision ? decision : null}
        />,
      );
    });
    return host;
  }

  it("marks the desktop conversation while the decision sits in the row above the input", () => {
    const host = mount("wide", true);
    const chat = host.querySelector<HTMLElement>(".group-chat")!;
    expect(chat.hasAttribute("data-decision-row")).toBe(true);
    const row = chat.querySelector(".group-chat-dock > .conversation-composer-top.has-decision")!;
    expect(row).not.toBeNull();
    // 결정 묶음은 가운데 칸에, 설정은 왼쪽 칸에 선다 — 읽는 동안 비켜나는 쪽은 양끝 칸뿐이다.
    expect(row.querySelector(".conversation-composer-top-center > .group-chat-decision > .commodore-decision-line")).not.toBeNull();
    expect(row.querySelector(".conversation-composer-top-start > .settings-chips")).not.toBeNull();
  });

  it("leaves the conversation unmarked without a waiting decision", () => {
    const host = mount("wide", false);
    expect(host.querySelector(".group-chat")!.hasAttribute("data-decision-row")).toBe(false);
  });

  it("leaves the phone layout unmarked, with the decision line as its own dock row", () => {
    const host = mount("compact", true);
    const chat = host.querySelector<HTMLElement>(".group-chat")!;
    expect(chat.hasAttribute("data-decision-row")).toBe(false);
    expect(chat.querySelector(".group-chat-dock > .commodore-decision-line")).not.toBeNull();
    expect(chat.querySelector(".has-decision")).toBeNull();
  });
});
