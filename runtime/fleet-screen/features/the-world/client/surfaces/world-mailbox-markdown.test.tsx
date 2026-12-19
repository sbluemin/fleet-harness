// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorldQuestBoardData, WorldSnapshot } from "../../shared/world-types.js";
import { resetWorldProgressData } from "../world-store.js";
import { parseInlineMarkdownLinks, WorldInlineMarkdown } from "./world-inline-markdown.js";
import {
  computeMailboxCounts,
  computeMailboxUnreadCount,
  isExplicitMailboxReport,
  mailboxMissionKey,
  mailboxReportKey,
  resolveMailboxMissionKey,
  WorldMailbox,
  type WorldMailboxItem,
} from "./world-mailbox.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SNAPSHOT: WorldSnapshot = {
  zones: [],
  villages: [],
  actors: [
    {
      id: "commodore:c1",
      role: "commodore",
      name: "Atlas",
      subtitle: "Commodore",
      zoneId: "plaza",
      homeX: 0,
      homeZ: 0,
      baseId: 0,
      shape: "bang",
      tone: "amber",
      quaker: null,
      hat: null,
      state: "idle",
      activity: null,
      needsAttention: true,
      summaryLines: [],
      commodoreId: "c1",
    },
  ],
  activeCount: 1,
  totalPopulation: 1,
  attentionCount: 1,
};

const SAMPLE_QUEST_DATA: WorldQuestBoardData = {
  asks: [
    {
      id: "ask-1",
      askId: "ask-1",
      objectiveId: null,
      commodoreId: "c1",
      commodoreActorId: "commodore:c1",
      commodoreName: "Atlas",
      commodoreTone: "amber",
      reason: "Approve deployment plan?",
      firstQuestion: "Approve deployment plan?",
      questionCount: 1,
      at: 1000,
    },
  ],
  pendingApprovalsCount: 0,
  pendingApprovals: [],
  reviewMissions: [],
  activeMissions: [],
  completedMissions: [
    {
      id: "m-done-1",
      objectiveId: "obj-1",
      title: "Ship P0 fix",
      commodoreId: "c1",
      commodoreActorId: "commodore:c1",
      commodoreName: "Atlas",
      commodoreTone: "amber",
      status: "completed",
      progressDone: 2,
      progressTotal: 2,
      personWaiting: false,
      activityAt: 2000,
      doneAt: 2000,
    },
  ],
  totalUrgentCount: 1,
};

const SAMPLE_REPORTS: readonly WorldMailboxItem[] = [
  {
    key: "commodore:c1:seq:1",
    kind: "report",
    title: "Atlas's Latest Report",
    summary: "리뷰 완료: [PR #2890](https://github.com/sbluemin/fleet-harness/pull/2890) 및 https://example.com/meadow.",
    commodoreId: "c1",
    commodoreName: "Atlas",
    commodoreTone: "amber",
    actorId: "commodore:c1",
    at: 3000,
  },
];

describe("WorldInlineMarkdown security & rendering contract", () => {
  let mountNode: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    resetWorldProgressData();
    mountNode = document.createElement("div");
    document.body.appendChild(mountNode);
    root = createRoot(mountNode);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    mountNode?.remove();
    mountNode = null;
    root = null;
  });

  it("renders http/https markdown and bare links safely and blocks unsafe schemes", () => {
    const unsafeText = [
      "[PR #2890](https://github.com/sbluemin/fleet-harness/pull/2890)",
      "[XSS](javascript:alert(1))",
      "[Data](data:text/html,<script>alert(1)</script>)",
      "[VB](vbscript:msgbox(1))",
      "[ProtoRel](//evil.example/x)",
      "참고: https://example.com/meadow.",
    ].join(" ");

    const tokens = parseInlineMarkdownLinks(unsafeText);
    const links = tokens.filter((t) => t.kind === "link");
    expect(links).toEqual([
      { kind: "link", label: "PR #2890", href: "https://github.com/sbluemin/fleet-harness/pull/2890" },
      { kind: "link", label: "https://example.com/meadow", href: "https://example.com/meadow" },
    ]);

    const onCardClick = vi.fn();
    act(() => {
      root!.render(
        <div onClick={onCardClick}>
          <WorldInlineMarkdown text={unsafeText} />
        </div>,
      );
    });

    const anchors = Array.from(mountNode!.querySelectorAll("a"));
    expect(anchors).toHaveLength(2);
    expect(anchors[0]!.getAttribute("href")).toBe("https://github.com/sbluemin/fleet-harness/pull/2890");
    expect(anchors[0]!.textContent).toBe("PR #2890");
    expect(anchors[0]!.getAttribute("target")).toBe("_blank");
    expect(anchors[0]!.getAttribute("rel")).toBe("noopener noreferrer");

    expect(anchors[1]!.getAttribute("href")).toBe("https://example.com/meadow");
    expect(mountNode!.textContent).toContain("[XSS](javascript:alert(1))");
    expect(mountNode!.textContent).toContain("[Data](data:text/html,<script>alert(1)</script>)");
    expect(mountNode!.textContent).toContain("[VB](vbscript:msgbox(1))");

    act(() => {
      anchors[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it("excludes casual 1-line chat replies from mailbox reports while admitting explicit reports", () => {
    expect(isExplicitMailboxReport("이상 없습니다.")).toBe(false);
    expect(isExplicitMailboxReport("알겠습니다, 바로 확인해 볼게요.")).toBe(false);
    expect(isExplicitMailboxReport("Sounds good, on it!")).toBe(false);
    expect(isExplicitMailboxReport("[XSS](javascript:alert(1)) 확인")).toBe(false);

    expect(isExplicitMailboxReport("[PR #2890](https://github.com/sbluemin/fleet-harness/pull/2890) 확인 완료")).toBe(true);
    expect(isExplicitMailboxReport("상태 보고: 빌드와 테스트가 모두 통과했습니다.")).toBe(true);
    expect(isExplicitMailboxReport("Summary: all checks green")).toBe(true);
    expect(isExplicitMailboxReport("## 작업 결과\n- typecheck 통과\n- build 통과")).toBe(true);
    expect(isExplicitMailboxReport("요약\n```openui-lang\nroot = Card(\"현황\", [])\n```")).toBe(true);
  });

  it("separates approvals, attention items, and unread news and zeroes unread news on Mark all read", () => {
    const initial = computeMailboxCounts(SAMPLE_QUEST_DATA, [], SAMPLE_REPORTS);
    expect(initial).toEqual({ approvals: 0, attention: 1, pendingDecisions: 1, unreadNews: 2, total: 3 });

    const withApprovals = computeMailboxCounts(
      { ...SAMPLE_QUEST_DATA, pendingApprovalsCount: 2 },
      [],
      SAMPLE_REPORTS,
    );
    expect(withApprovals).toEqual({ approvals: 2, attention: 1, pendingDecisions: 3, unreadNews: 2, total: 5 });

    const afterRead = computeMailboxCounts(
      SAMPLE_QUEST_DATA,
      [mailboxMissionKey("m-done-1"), mailboxReportKey("commodore:c1:seq:1")],
      SAMPLE_REPORTS,
    );
    expect(afterRead).toEqual({ approvals: 0, attention: 1, pendingDecisions: 1, unreadNews: 0, total: 1 });

    act(() => {
      root!.render(
        <WorldMailbox
          open
          locale="en"
          questData={SAMPLE_QUEST_DATA}
          snapshot={SAMPLE_SNAPSHOT}
          reportItems={SAMPLE_REPORTS}
          onClose={() => {}}
        />,
      );
    });

    expect(mountNode!.querySelector('[data-mailbox-pending-redirect="true"]')).toBeNull();
    expect(mountNode!.querySelector(".the-world-mailbox-card.is-urgent")).toBeNull();
    expect(mountNode!.querySelector('[data-mailbox-badge="unread-news"]')?.textContent).toBe("2 unread news");
    const renderedLink = mountNode!.querySelector<HTMLAnchorElement>(".the-world-mailbox-item-summary a");
    expect(renderedLink?.textContent).toBe("PR #2890");
    expect(renderedLink?.getAttribute("href")).toBe("https://github.com/sbluemin/fleet-harness/pull/2890");

    // Keyboard Enter on an unread mailbox card marks that item read (replacing per-card read buttons)
    const firstUnreadCard = mountNode!.querySelector<HTMLElement>(".the-world-mailbox-item.is-unread");
    expect(firstUnreadCard).not.toBeNull();
    expect(firstUnreadCard!.tabIndex).toBe(0);
    act(() => {
      firstUnreadCard!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(firstUnreadCard!.classList.contains("is-unread")).toBe(false);
    expect(mountNode!.querySelector('[data-mailbox-badge="unread-news"]')?.textContent).toBe("1 unread news");

    const markAllBtn = mountNode!.querySelector<HTMLButtonElement>('button[aria-label="Mark all read"]');
    expect(markAllBtn).not.toBeNull();
    act(() => {
      markAllBtn!.click();
    });

    expect(mountNode!.querySelector('[data-mailbox-pending-redirect="true"]')).toBeNull();
    expect(mountNode!.querySelector('[data-mailbox-badge="unread-news"]')?.textContent).toBe("0 unread news");
    expect(mountNode!.querySelector('button[aria-label="Mark all read"]')).toBeNull();
  });

  it("normalizes completed mail read state by objectiveId across live and /finished transitions, legacy keys, and console read watermarks", () => {
    const liveMission = {
      ...SAMPLE_QUEST_DATA.completedMissions[0]!,
      id: "objectives:obj-42",
      objectiveId: "obj-42",
      doneAt: 5_000,
      activityAt: 5_000,
    };
    const finishedMission = {
      ...liveMission,
      id: "objective:obj-42",
      objectiveId: "obj-42",
    };
    const liveQuestData: WorldQuestBoardData = {
      ...SAMPLE_QUEST_DATA,
      completedMissions: [liveMission],
    };
    const finishedQuestData: WorldQuestBoardData = {
      ...SAMPLE_QUEST_DATA,
      completedMissions: [finishedMission],
    };

    // Pending decisions stay separate from unread news in computeMailboxUnreadCount
    expect(computeMailboxUnreadCount({ ...SAMPLE_QUEST_DATA, completedMissions: [] }, [])).toBe(0);

    // Canonical key stays identical across live cluster (`objectives:<id>`) and /finished (`objective:<id>`)
    const canonicalKey = resolveMailboxMissionKey(liveMission);
    expect(canonicalKey).toBe("mission:obj-42");
    expect(resolveMailboxMissionKey(finishedMission)).toBe(canonicalKey);
    expect(computeMailboxCounts(finishedQuestData, [canonicalKey]).unreadNews).toBe(0);

    // Legacy stored keys (`mission:objectives:<id>`, `mission:objective:<id>`, raw `mission:<id>`) remain compatible
    expect(computeMailboxCounts(liveQuestData, ["mission:objectives:obj-42"]).unreadNews).toBe(0);
    expect(computeMailboxCounts(finishedQuestData, ["mission:objectives:obj-42"]).unreadNews).toBe(0);
    expect(computeMailboxCounts(liveQuestData, ["mission:objective:obj-42"]).unreadNews).toBe(0);
    expect(computeMailboxCounts(finishedQuestData, ["mission:objective:obj-42"]).unreadNews).toBe(0);
    expect(computeMailboxCounts(SAMPLE_QUEST_DATA, ["mission:m-done-1"]).unreadNews).toBe(0);

    // Console objective detail read watermark covers completion time, not stale in-progress views
    expect(computeMailboxCounts(finishedQuestData, [], undefined, new Map([["obj-42", 4_999]])).unreadNews).toBe(1);
    expect(computeMailboxCounts(finishedQuestData, [], undefined, new Map([["obj-42", 5_000]])).unreadNews).toBe(0);

    // WorldMailbox renders canonical key and honors consoleReadWatermarks
    act(() => {
      root!.render(
        <WorldMailbox
          open
          locale="en"
          questData={finishedQuestData}
          snapshot={SAMPLE_SNAPSHOT}
          consoleReadWatermarks={new Map([["obj-42", 5_000]])}
          onClose={() => {}}
        />,
      );
    });
    const item = mountNode!.querySelector<HTMLElement>('[data-mailbox-item-key="mission:obj-42"]');
    expect(item).not.toBeNull();
    expect(item!.getAttribute("data-mailbox-unread")).toBe("false");
    expect(mountNode!.querySelector('[data-mailbox-badge="unread-news"]')?.textContent).toBe("0 unread news");
  });
});
