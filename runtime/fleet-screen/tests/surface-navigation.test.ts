// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openChatFile } from "../core/client/src/integration/chat-file.js";
import { bindTestStorage, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import type { PaneDescriptor } from "../features/workspace/shared/pane.js";
import { parseFileRef, isAbsolute } from "@fleet-console/markdown/file-ref";
import { createHostCapabilities, createHostPaneTargetPorts } from "../core/client/src/integration/feature-capabilities.js";
import { landPaneTarget, type PaneTargetBinding } from "../core/client/src/chrome/pane/pane-target.js";
import { getPaneStoreSnapshot, __resetPaneStoreForTests } from "../core/client/src/chrome/pane/pane-store.js";
import { getRailStoreSnapshot } from "../core/client/src/chrome/rail/rail-store.js";
import { getState, setState, setActiveObjective, applyObjectiveRemoved } from "../core/client/src/integration/store.js";
import { prepareCommodoreRemovalStage } from "../core/client/src/integration/commodore-deletion.js";
import { bindConsoleNavigate } from "../core/client/src/integration/console-location.js";
import { searchRailPanels } from "../core/client/src/integration/objective-search.js";

import { getSettingsModalSnapshot, closeSettingsModal } from "../features/settings/client/settings-door.js";
import { clearConversationStage, closeConversationSurface, getConversationSurface, isConversationStageEmpty, openConversationSurface, resumeConversationStage } from "../features/workspace/client/conversation/conversation-surface-store.js";
import { closeTheaterInbox, readTheaterInboxState } from "../features/workspace/client/theater-inbox/store.js";
import { getViewedTheaterId } from "../core/client/src/integration/viewed-theater.js";
import { replaceCommodoreList, setZoneCommodore } from "../features/commodore/client/commodore-list.js";
import { isCommodoreConversationSelected } from "../features/commodore/client/commodore-conversation-nav.js";
import { EMPTY_RUN_TOTALS } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { __setViewportNarrowForTests } from "../core/client/src/integration/view-mode-store.js";
import { getMobileDestination, registerMobileDestinationEntries, setMobileDestination } from "../core/client/src/chrome/mobile/mobile-store.js";

// 기존 팔레트·컴포저 검사는 외부 처리기의 Theater 착지와 재요청을 실행하지 않는다.
// 이 대표 경로는 SDK 요청과 팔레트가 같은 저장소 경계에서 주소를 보존하는지 확인한다.
// 파일을 읽으려는 요청이 대화를 닫거나 설정 포커스 요청을 남기지 않는지도 같은 경계에서 확인한다.
let testStorage: BoundTestStorage | null = null;
beforeEach(() => { testStorage = bindTestStorage(); });
afterEach(() => { __resetPaneStoreForTests(); closeSettingsModal(); closeConversationSurface(); closeTheaterInbox(); registerMobileDestinationEntries(new Set()); setMobileDestination({ kind: "home" }); __setViewportNarrowForTests(false); replaceCommodoreList([]); setZoneCommodore(null); testStorage?.unbind(); testStorage = null; });

it("lands SDK and palette targets in the requested Theater with a fresh request id", async () => {
  const unbind = bindConsoleNavigate(() => undefined);
  replaceCommodoreList([{ commodoreId: "owner", label: "owner", theaters: [{ theaterId: "b", label: "b", status: "available" as const }, { theaterId: "a", label: "a", status: "available" as const }], active: false, run: { phase: "off" as const, totals: EMPTY_RUN_TOTALS } }]);
  const pane: PaneDescriptor = { id: "file-doc", role: "detail", mounts: ["rail"], title: () => "File", render: () => null };
  const bindings: PaneTargetBinding[] = [{ entry: { id: "files", title: "Files", icon: null, panes: [pane.id], handles: { openFile: () => ({ paneId: pane.id }) } }, panes: [pane] }];
  const host = createHostCapabilities(undefined, { railBindings: bindings });
  openConversationSurface("conversation", { theaterId: "b", commodoreId: "owner" });
  const conversation = getConversationSurface();
  expect(conversation).not.toBeNull();
  try {
    const request = { theaterId: "b", path: "src/main.ts", pathKind: "theater-relative" as const, line: 12, column: 3, source: "agent-chat" as const };
    expect(await host.navigate.openFile(request)).toEqual({ ok: true });
    const first = getPaneStoreSnapshot().rail[0]!;
    expect(getRailStoreSnapshot().activePanelId).toBe("files");
    expect(first.params).toMatchObject({ theaterId: "b", path: "src/main.ts", pathKind: "theater-relative", line: "12", column: "3" });
    expect(await host.navigate.openFile(request)).toEqual({ ok: true });
    expect(getPaneStoreSnapshot().rail[0]!.params.requestId).not.toBe(first.params.requestId);
    expect(getConversationSurface()).toBe(conversation);
    expect(readTheaterInboxState()).toBeNull();
    setZoneCommodore("owner");
    expect(landPaneTarget({ paneId: pane.id, theaterId: "a", params: { path: "README.md" } }, createHostPaneTargetPorts(bindings), "files")).toEqual({ ok: true });
    expect(getPaneStoreSnapshot().rail[0]!.params).toMatchObject({ theaterId: "a", path: "README.md" });
    expect(getViewedTheaterId()).toBe("a");
    expect(getConversationSurface()).toBeNull();
    expect(readTheaterInboxState()?.focusRequest).toBeNull();
    expect(getRailStoreSnapshot().activePanelId).toBe("files");
    const queries: string[] = [];
    const results = await searchRailPanels([{ id: "files", title: "Files", fileReferences: true, search: async ({ query }) => {
      queries.push(query);
      return [
        { id: "fuzzy", title: "Other", activate: () => ({ paneId: pane.id }) },
        { id: "exact", title: "main.ts", exact: true, activate: () => ({ paneId: pane.id, theaterId: "b", params: { path: query } }) },
      ];
    } }], "src/main.ts:12:3", "b", new AbortController().signal);
    expect(queries).toEqual(["src/main.ts"]);
    expect(results[0]!.results[0]!.exact).toBe(true);
    const target = await results[0]!.results[0]!.activate();
    expect(target).toBeTruthy();
    landPaneTarget(target!, createHostPaneTargetPorts(bindings), "files");
    expect(getPaneStoreSnapshot().rail[0]!.params).toMatchObject({ theaterId: "b", path: "src/main.ts", line: "12", column: "3" });

    const settings = { ...pane, id: "settings", role: "primary" as const };
    const settingsHost = createHostCapabilities(undefined, { railBindings: [{ entry: { id: "settings", title: "Settings", icon: null, panes: ["settings"] }, panes: [settings] }] });
    settingsHost.rail.open("settings", { section: "experiments" });
    expect(getSettingsModalSnapshot()).toEqual({ open: true, section: "experiments" });
    expect(await createHostCapabilities().navigate.openFile(request)).toEqual({ ok: false, reason: "no_handler" });
    host.consoleState.viewTheater!("a");
    expect(readTheaterInboxState()).toMatchObject({ theaterId: "a", address: { sectionId: "console:settings", pageId: "theaters" } });
    expect(readTheaterInboxState()?.focusRequest).not.toBeNull();

    // 데스크톱 착지 검사만으로는 폰 화면이 주소로 primary 를 다시 열 때 요청을 잃는 결함을 잡지 못한다.
    const destinationPane = { ...pane, id: "destination-pane", role: "primary" as const };
    const destinationHost = createHostCapabilities(undefined, { railBindings: [{ entry: { id: "destination", title: "Destination", icon: null, panes: [destinationPane.id], mobile: { destination: { order: 0 } } }, panes: [destinationPane] }] });
    // 모바일 틀이 아직 목적지 목록을 등록하지 않은 배치 전환 순간에도 선언만으로 화면에 착지한다.
    __setViewportNarrowForTests(true);
    destinationHost.rail.open("destination", { theaterId: "b", page: "details" });
    const address = getMobileDestination();
    expect(address).toMatchObject({ kind: "plugin", entryId: "destination", params: { theaterId: "b", page: "details" } });
    if (address.kind !== "plugin") throw new Error("destination not opened");
    destinationHost.rail.open(address.entryId, address.params);
    expect(getPaneStoreSnapshot().rail.find((instance) => instance.paneId === destinationPane.id)?.params).toMatchObject({ theaterId: "b", page: "details" });
  } finally { unbind(); }
});

it("reads an unregistered objective theater as the owning commodore's registered Theater", () => {
  const commodore = (commodoreId: string, theaterIds: readonly string[]) => ({
    commodoreId, label: commodoreId, theaters: theaterIds.map((theaterId) => ({ theaterId, label: theaterId, status: "available" as const })), active: false, run: { phase: "off" as const, totals: EMPTY_RUN_TOTALS },
  });
  setState({ activeObjectiveId: null, objectiveRecords: [] });
  replaceCommodoreList([
    commodore("owner-a", ["shared"]),
    commodore("owner-b", ["shared"]),
    commodore("owner-c", ["shared", "other"]),
  ]);
  openConversationSurface("objective-fresh", { objectiveId: "stored", theaterId: "9c56bd5e5148", commodoreId: "owner-a" });
  expect(getViewedTheaterId()).toBe("shared");
  // 시작 전 목표 표면은 params.commodoreId를 실어도 사령관 대화로 오인하지 않는다.
  expect(isCommodoreConversationSelected("owner-a")).toBe(false);
  openConversationSurface("commodore", { commodoreId: "owner-a" });
  expect(isCommodoreConversationSelected("owner-a")).toBe(true);
  openConversationSurface("objective-fresh", { objectiveId: "stored-b", theaterId: "9c56bd5e5148", commodoreId: "owner-b" });
  expect(getViewedTheaterId()).toBe("shared");
  openConversationSurface("objective-fresh", { objectiveId: "ambiguous", theaterId: "9c56bd5e5148", commodoreId: "owner-c" });
  expect(getViewedTheaterId()).toBeNull();
  openConversationSurface("objective-fresh", { objectiveId: "picked", theaterId: "other", commodoreId: "owner-c" });
  expect(getViewedTheaterId()).toBe("other");
  openConversationSurface("objective-fresh", { objectiveId: "foreign", theaterId: "other", commodoreId: "owner-a" });
  expect(getViewedTheaterId()).toBeNull();
  openConversationSurface("objective-fresh", { objectiveId: "hash", theaterId: "9c56bd5e5148", commodoreId: "owner-a" });
  expect(getViewedTheaterId()).toBe("shared");
  closeConversationSurface();
  const stored = { id: "stored-record", commodoreId: "owner-a", theaterId: "9c56bd5e5148", title: "Stored", ts: { createdAt: 1, updatedAt: 1 } };
  setState({ objectiveRecords: [stored], activeObjectiveId: stored.id });
  expect(getViewedTheaterId()).toBe("shared");
  expect(isCommodoreConversationSelected("owner-a")).toBe(true);
});

// 기존 이동 검사는 삭제 뒤 늦게 실행되는 기본 선택이 다른 수신자를 활성화하는 경계를 지나지 않는다.
it("keeps a deleted conversation's stage empty until an explicit conversation is opened", () => {
  const before = getState();
  __setViewportNarrowForTests(false);
  try {
    setState({});
    openConversationSurface("commodore", { commodoreId: "deleted-owner" });
    prepareCommodoreRemovalStage("deleted-owner");
    expect(getConversationSurface()).toBeNull();
    expect(isConversationStageEmpty()).toBe(true);
    // 이전 render의 effect나 기본 선택은 명시적으로 비운 무대를 다시 채우지 못한다.
    setActiveObjective("other-owner-objective", { fromStage: true });
    expect(getState().activeObjectiveId).toBeNull();
    setActiveObjective("chosen-objective");
    expect(isConversationStageEmpty()).toBe(false);
    expect(getState().activeObjectiveId).toBe("chosen-objective");

    clearConversationStage();
    openConversationSurface("commodore", { commodoreId: "chosen-owner" });
    expect(isConversationStageEmpty()).toBe(false);
    // 보통 표면 닫기와 보관의 null 선택에는 삭제 전용 차단을 켜지 않는다.
    closeConversationSurface();
    setActiveObjective(null);
    setActiveObjective("remaining-objective", { fromStage: true });
    expect(getState().activeObjectiveId).toBe("remaining-objective");

    const target = { id: "target-objective", commodoreId: "deleted-owner", theaterId: "a", title: "Target", ts: { createdAt: 1, updatedAt: 1 } };
    const other = { ...target, id: "other-objective", commodoreId: "other-owner", title: "Other" };
    setState({ objectiveRecords: [target, other] });
    setActiveObjective(target.id);
    prepareCommodoreRemovalStage(other.commodoreId);
    expect(getState().activeObjectiveId).toBe(target.id);
    expect(isConversationStageEmpty()).toBe(false);
    // removing는 목표 제거 전 들어온다. 삭제 버튼을 누른 창이 아니어도 소유자를 잃기 전에 비운다.
    prepareCommodoreRemovalStage(target.commodoreId);
    applyObjectiveRemoved(target.id);
    setActiveObjective(other.id, { fromStage: true });
    expect(getState().objectiveRecords).toEqual([other]);
    expect(getState().activeObjectiveId).toBeNull();
    expect(isConversationStageEmpty()).toBe(true);
    // 사령관 삭제 신호 없는 보통 목표 제거는 기존 기본 선택을 그대로 허용한다.
    setState({ objectiveRecords: [target, other] });
    setActiveObjective(target.id);
    applyObjectiveRemoved(target.id);
    setActiveObjective(other.id, { fromStage: true });
    expect(getState().activeObjectiveId).toBe(other.id);
    expect(isConversationStageEmpty()).toBe(false);
  } finally { resumeConversationStage(); setState(before); }
});

it("keeps file coordinates separate from schemes and absolute-path classification", () => {
  expect(parseFileRef('("src/main.ts:12:3"),')).toEqual({ path: "src/main.ts", line: 12, column: 3 });
  const absolute = parseFileRef("C:\\work\\main.ts(12,3)");
  expect(absolute).toEqual({ path: "C:/work/main.ts", line: 12, column: 3 });
  expect(isAbsolute(absolute!)).toBe(true);
  expect(parseFileRef("src/main.ts#L12C3")).toEqual({ path: "src/main.ts", line: 12, column: 3 });
  expect(parseFileRef("https://example.com/main.ts:12")).toBeNull();
  expect(parseFileRef("main.ts:0")).toBeNull();
});

it("never hands a remote or synthetic chat link to the local OS", async () => {
  const openLocalPath = vi.fn(async () => ({ ok: true as const }));
  const shell = { openLocalPath } as unknown as Parameters<typeof openChatFile>[3];
  const server = {
    connection: { kind: "remote" },
    request: async () => Response.json({ kind: "document", canonicalPath: "/work/doc.pdf" }),
  };
  const servers = { active: () => server } as unknown as Parameters<typeof openChatFile>[2];
  const request = { source: "agent-chat", objectiveId: "obj", theaterId: "t", path: "doc.pdf", pathKind: "theater-relative" } as const;
  const gesture = { type: "click", isTrusted: true, button: 0 } as MouseEvent;
  expect(await openChatFile(request, gesture, servers, shell)).toEqual({ ok: false, reason: "local_only" });
  server.connection.kind = "home";
  expect(await openChatFile(request, new MouseEvent("click"), servers, shell)).toMatchObject({ ok: false });
  expect(openLocalPath).not.toHaveBeenCalled();
  expect(await openChatFile(request, gesture, servers, shell)).toEqual({ ok: true });
  expect(openLocalPath).toHaveBeenCalledWith("/work/doc.pdf");
});
