// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { bindViewModeLayoutPolicy } from "../../../../../../core/client/src/integration/view-mode-store.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../../../shared/conversation/types.js";
import { ComposerTopEntriesProvider } from "../composer-top-entries.js";
import { GroupConversation, type ConversationLogSnapshot } from "./group-conversation.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const COMMANDER: ConversationSpeaker = { kind: "commander", name: "지휘관", objectiveId: "obj-root" };
const COMMODORE: ConversationSpeaker = { kind: "commodore", name: "사령관", commodoreId: "comm-1" };
const PARTICIPANTS: readonly ConversationParticipant[] = [
  { speaker: COMMODORE, activity: "running" },
  { speaker: COMMANDER, activity: "idle" },
];

const SNAPSHOT: ConversationLogSnapshot = {
  rootObjectiveId: "obj-root",
  entries: [],
  participants: PARTICIPANTS,
  working: [COMMODORE],
  decision: null,
  holds: [],
  preview: null,
  loading: false,
  truncated: false,
  unavailableObjectiveIds: [],
};

const QUOTA_ENTRY = { id: "quota:summary", render: () => <span data-test-quota-ring="">ring</span> };

describe("GroupConversation composer top row while a decision is pending", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function mount(props: Partial<React.ComponentProps<typeof GroupConversation>>) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    act(() => {
      root.render(
        <ComposerTopEntriesProvider value={[QUOTA_ENTRY]}>
          <GroupConversation
            snapshot={SNAPSHOT}
            language="ko"
            composer={<textarea aria-label="입력" />}
            inlineWorking
            composerTopEntries
            composerLead={<span data-test-lead="">settings</span>}
            {...props}
          />
        </ComposerTopEntriesProvider>,
      );
    });
    return host;
  }

  it("keeps the desktop quota ring beside the settings lead, without reviving the working line", () => {
    cleanups.push(bindViewModeLayoutPolicy("wide"));
    const idle = mount({});
    const idleRow = idle.querySelector<HTMLElement>(".group-chat-dock > .conversation-composer-top");
    expect(idleRow?.querySelector("[data-test-quota-ring]")).not.toBeNull();
    while (cleanups.length > 1) cleanups.pop()?.();

    const pending = mount({ decision: { line: <div data-test-decision-line="">decision</div>, card: null } });
    const row = pending.querySelector<HTMLElement>(".group-chat-dock > .conversation-composer-top");
    expect(row).not.toBeNull();
    expect(row!.querySelector(".conversation-composer-top-start [data-test-lead]")).not.toBeNull();
    expect(row!.querySelector(".conversation-composer-top-end [data-test-quota-ring]")).not.toBeNull();
    expect(row!.querySelector(".conversation-composer-top-center")!.childElementCount).toBe(0);
  });
});
