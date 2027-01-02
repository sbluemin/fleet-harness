import { describe, expect, it } from "vitest";

import {
  CHAT_COMMAND_POLICY,
  classifyChatCommand,
  isChatCommandLane,
  isClassifiedChatCommand,
} from "../../features/execution/host/agent/chat-command-policy.js";

describe("chat command policy", () => {

  it("gives a Console target to exactly the commands Console answers", () => {
    const routed = Object.entries(CHAT_COMMAND_POLICY)
      .filter(([, rule]) => rule.disposition === "console")
      .map(([name, rule]) => [name, rule.target] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    expect(routed).toEqual([["clear", "clear"], ["context", "context"], ["effort", "effort"], ["model", "model"]]);
  });

  it("puts a ledger lane on exactly the commands that reach the child", () => {
    // `/context`는 지원되지만 자식에게 가지 않으므로 원장에 줄을 갖지 않는다. `/clear`는
    // Console이 중개하지만 문맥을 비우는 것은 자식뿐이라 간다 — 두 축은 직교한다.
    const lane = Object.keys(CHAT_COMMAND_POLICY).filter((name) => isChatCommandLane(name)).sort();
    expect(lane).toEqual(["clear", "compact", "reload-skills"]);
  });

  it("does not stand up a name it has never seen", () => {
    // 지원 목록이 선별이므로 모르는 내장 명령은 세우지 않는다. 이것이 카탈로그의 fail-open과
    // 모순되지 않는 이유: 표에 없는 이름은 카탈로그가 내장 명령이 아니라 **스킬**로 읽어 그대로
    // 세운다. 사라지는 것은 우리가 아는 내장 명령 중 고르지 않은 것뿐이다.
    expect(classifyChatCommand("some-future-command")).toEqual({ disposition: "hidden" });
    expect(isClassifiedChatCommand("some-future-command")).toBe(false);
    expect(isChatCommandLane("some-future-command")).toBe(false);
  });
});
