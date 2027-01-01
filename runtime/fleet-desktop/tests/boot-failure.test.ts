import { describe, expect, it, vi } from "vitest";

import { describeBootFailure, showBootFailureAndExit } from "../src/boot-dialogs.js";

describe("desktop boot failure notice", () => {

  it("localizes boot failure notices without dumping raw error codes", () => {
    const koNotice = describeBootFailure(new Error("EEXIST"), "/fleet/logs", "ko");
    expect(koNotice.title).toBe("Fleet Console을 시작하지 못했어요");
    expect(koNotice.detail).toContain("/fleet/logs");
    expect(koNotice.detail).not.toMatch(/Reported cause|EEXIST/);

    const enNotice = describeBootFailure(new Error("console_lock_held"), "/fleet/logs", "en");
    expect(enNotice.title).toBe("Could not start Fleet Console");
    expect(enNotice.detail).toContain("/fleet/logs");
    expect(enNotice.detail).not.toMatch(/Reported cause|console_lock_held/);
  });

  it("shows the notice before exiting, and exits even when the dialog cannot open", () => {
    const order: string[] = [];
    showBootFailureAndExit(new Error("managed_node_engine_unsupported"), {
      showErrorBox: () => { order.push("dialog"); },
      exit: () => { order.push("exit"); },
    });
    // 예전에는 stderr 한 줄만 남기고 종료해, Finder로 연 사용자에게는 창이 그냥 뜨지 않았다.
    expect(order).toEqual(["dialog", "exit"]);

    const exit = vi.fn();
    showBootFailureAndExit(new Error("boom"), {
      showErrorBox: () => { throw new Error("no display"); },
      exit,
    });
    expect(exit).toHaveBeenCalledWith(1);
  });
});
