import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createGlobalSettingsRouter, createSettingsDocumentRouter, readExperimentSettings, sanitizeConsoleSettingsData } from "../features/settings/host/settings-domain.js";
import type { ConsoleSettingsData, ConsoleGeneralSettings } from "../features/settings/host/settings-domain.js";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { DEFAULT_EXPERIMENT_SETTINGS, resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { COMPANION_APPEARANCE_INVALIDATED_HEADER } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { createTheWorldFeature } from "../features/the-world/host/index.js";
import {
  THE_WORLD_CAMPAIGN_DISPATCH_PATH,
  THE_WORLD_CAMPAIGN_STATUS_PATH,
  THE_WORLD_CAMPAIGNS_PATH,
  THE_WORLD_PLAYBOOKS_PATH,
} from "@fleet-console/protocol/features/the-world/shared/world-campaign-contract";
import { THE_WORLD_METRICS_PATH } from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";

const DEFAULT_REMOTE_ACCESS = {
  enabled: false,
  publicEndpointEnabled: false,
  listenAddress: "",
  advertisedHost: "",
  listenPort: { mode: "auto", value: 49_152 },
  advertisedPort: { mode: "auto", value: 49_153 },
  acknowledgment: null,
} as const;

interface WriteJsonCall {
  readonly status: number;
  readonly body: unknown;
}

interface RouterHarnessOptions {
  readonly authorized?: boolean;
  readonly local?: boolean;
  readonly installation?: "available" | "missing" | "unsupported";
  readonly body?: unknown;
  readonly bodyNull?: boolean;
  readonly general?: ConsoleGeneralSettings;
  readonly quota?: ConsoleSettingsData["quota"];
  readonly onThemeChanged?: (theme: "dark" | "light") => void;
  readonly onRemoteAccessChanged?: (change: { readonly previous: ConsoleGeneralSettings["remoteAccess"] & {}; readonly next: ConsoleGeneralSettings["remoteAccess"] & {} }) => void;
}

describe("global settings routes", () => {
  it("drops retired execution settings on load and serves only /api/v1/settings/quota while deriving read-only UI font defaults", async () => {
    const harness = createRouterHarness({
      general: { uiFont: { source: "system", familyName: "Inter", size: 16 } },
      quota: { toolbarProviders: ["claude"] },
    });
    expect(await harness.router({ req: jsonReq("POST"), res: res(), pathname: "/api/v1/settings/fonts/migration" })).toBe(false);
    await harness.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.writes[0]?.body).not.toHaveProperty("fontsMigrationPending");
    expect(harness.writes[0]?.body).toMatchObject({
      fonts: {
        ui: { font: { source: "system", familyName: "Inter" }, size: 16, cjk: "" },
        content: { font: { source: "inherit" }, size: 16, cjk: "" },
        code: DEFAULT_FONTS.code,
      },
    });
    expect(harness.currentGeneral()?.fonts).toBeUndefined();

    const docWrites: WriteJsonCall[] = [];
    const docRouter = createSettingsDocumentRouter({
      consoleSettingsStore: harness.store,
      isAuthorized: () => true,
      readJsonBody: async () => ({ toolbarProviders: ["claude", "codex"] }) as never,
      writeJson: (_res, status, body) => { docWrites.push({ status, body }); },
    });
    expect(await docRouter({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/execution" })).toBe(false);
    expect(await docRouter({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/execution" })).toBe(false);
    expect(await docRouter({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/quota" })).toBe(true);
    expect(docWrites[0]).toEqual({ status: 200, body: { value: { toolbarProviders: ["claude", "codex"] } } });
    expect(harness.currentData().quota).toEqual({ toolbarProviders: ["claude", "codex"] });

    // 기존 설정 파일에 예전 execution·plugins.terminal 필드가 남아 있어도 무리 없이 로드되고 퇴역 키는 정리된다.
    const sanitized = sanitizeConsoleSettingsData({
      version: 1,
      plugins: { terminal: { chatReadingWidth: "full" }, quota: { toolbarProviders: ["claude"] } },
      execution: { chatReadingWidth: "reading", chatHistoryAutoFold: false, scrollback: 10_000 },
    });
    expect(sanitized).not.toHaveProperty("execution");
    expect(sanitized.quota).toEqual({ toolbarProviders: ["claude"] });
  });


  it("round-trips the disabled Auto remote-access default without exposing bindHost", async () => {
    const remoteAccess = {
      enabled: false,
      publicEndpointEnabled: false,
      listenAddress: "",
      advertisedHost: "",
      listenPort: { mode: "auto", value: 49_152 },
      advertisedPort: { mode: "auto", value: 65_535 },
      acknowledgment: null,
    } as const;
    const harness = createRouterHarness({ authorized: true, body: { remoteAccess }, general: { remoteAccess } });

    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });

    expect(harness.currentGeneral()?.remoteAccess).toEqual(remoteAccess);
    expect(harness.writes[0]?.body).toMatchObject({ state: { remoteAccess } });
    expect(JSON.stringify(harness.writes[0]?.body)).not.toContain("bindHost");
  });

  it("requires the exact publicEndpointEnabled key and enables LAN-only without acknowledgment", async () => {
    const missingKey = { ...DEFAULT_REMOTE_ACCESS } as Record<string, unknown>;
    delete missingKey.publicEndpointEnabled;
    const invalid = createRouterHarness({ authorized: true, body: { remoteAccess: missingKey } });
    await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalid.writes[0]).toEqual({ status: 400, body: { error: "invalid_remote_access" } });

    const lanOnly = { ...DEFAULT_REMOTE_ACCESS, enabled: true, listenAddress: "192.0.2.10", advertisedHost: "", acknowledgment: null };
    const valid = createRouterHarness({ authorized: true, body: { remoteAccess: lanOnly } });
    await valid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(valid.writes[0]?.status).toBe(200);
    expect(valid.currentGeneral()?.remoteAccess).toEqual(lanOnly);
  });

  it("requires the exact numeric version-1 tuple before enabling remote access", async () => {
    const base = {
      enabled: true,
      publicEndpointEnabled: true,
      listenAddress: "192.0.2.10",
      advertisedHost: "console.example",
      listenPort: { mode: "custom", value: 50_001 },
      advertisedPort: { mode: "auto", value: 50_002 },
    } as const;
    for (const acknowledgment of [null, { version: 1, listenAddress: base.listenAddress, listenPort: 50_003, advertisedHost: base.advertisedHost, advertisedPort: 50_002 }]) {
      const harness = createRouterHarness({ authorized: true, body: { remoteAccess: { ...base, acknowledgment } } });
      await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
      expect(harness.writes[0]).toEqual({ status: 400, body: { error: "invalid_remote_access" } });
    }
    const acknowledgment = { version: 1 as const, listenAddress: base.listenAddress, listenPort: 50_001, advertisedHost: base.advertisedHost, advertisedPort: 50_002 };
    const harness = createRouterHarness({ authorized: true, body: { remoteAccess: { ...base, acknowledgment } } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.remoteAccess).toEqual({ ...base, acknowledgment });
  });

  it("stores only well-formed shortcut bindings and rejects a malformed chord outright", async () => {
    // companion 명령 id는 플러그인 id와 패널 id를 그대로 품는다 — 콜론·공백이 있어도 저장돼야 한다.
    const shortcuts = { "console.search-objectiveRecords": ["Mod+Shift+KeyB"], "console.new-taskforce": ["Mod+KeyJ", "Alt+Space"], "companion:my plugin:analyst:chat": ["Alt+Numpad1"] };
    const harness = createRouterHarness({ authorized: true, body: { shortcuts } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.shortcuts).toEqual(shortcuts);
    expect(harness.writes[0]?.body).toMatchObject({ state: { shortcuts } });

    // 물리 코드가 아닌 글자, 수식키 없는 조합, 중복 조합은 저장 전에 400이다 — 조용히 걸러 저장하면
    // 화면이 「저장됨」을 그리고 다른 창은 다른 조합을 발화한다.
    for (const malformed of [{ "console.search-objectiveRecords": ["Mod+b c"] }, { "console.search-objectiveRecords": ["KeyB"] }, { "console.search-objectiveRecords": ["Mod+ShiftLeft"] }, { "console.new-taskforce": ["Mod+KeyJ", "Mod+KeyJ"] }, { "console.search-objectiveRecords": "Mod+KeyB" }]) {
      const invalid = createRouterHarness({ authorized: true, body: { shortcuts: malformed } });
      await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
      expect(invalid.writes[0]).toEqual({ status: 400, body: { error: "invalid_shortcuts" } });
      expect(invalid.updateCalls).toBe(0);
    }
  });

  it("reserves computer access opt-in to the local owner and validates aide coordinates", async () => {
    const remote = createRouterHarness({ local: false, body: { experiments: { computerUse: true } } });
    await remote.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(remote.writes[0]?.status).toBe(403);
    expect(remote.updateCalls).toBe(0);
    const local = createRouterHarness({ body: { experiments: { computerUse: true } } });
    await local.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(local.currentGeneral()?.experiments?.computerUse).toBe(true);
    const retiredSelector = "computerUse" + "Backend";
    const stored = sanitizeConsoleSettingsData({ version: 1, general: { experiments: { computerUse: true, [retiredSelector]: "retired" } } });
    expect(stored.general?.experiments?.computerUse).toBe(true);
    expect(stored.general?.experiments).not.toHaveProperty(retiredSelector);
    const legacyWrite = createRouterHarness({ local: false, installation: "unsupported", general: stored.general, body: { experiments: { [retiredSelector]: "retired" } } });
    await legacyWrite.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyWrite.writes[0]?.status).toBe(200);
    expect(legacyWrite.currentGeneral()?.experiments?.computerUse).toBe(true);
    expect(legacyWrite.currentGeneral()?.experiments).not.toHaveProperty(retiredSelector);
    // 보조 AI 강도는 Agent SDK 사다리 안의 값만 받고, 하네스 센티넬 ultra는 거절한다.
    const ultra = createRouterHarness({ body: { experiments: { commodoreEffort: "ultra" } } });
    await ultra.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(ultra.writes[0]?.status).toBe(400);
    const missing = createRouterHarness({ installation: "missing", body: { experiments: { computerUse: true } } });
    await missing.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]).toMatchObject({ status: 409, body: { error: "computer_use_install_required" } });
    expect(missing.updateCalls).toBe(0);
  });

  it("keeps remote window previews on by default, lets only the host turn them off, and never resets an omitted value", async () => {
    // 결정 8cd1a62d: 원격 기기와 창 미리보기 공유는 기본 켜짐이고 호스트에서만 바꾼다.
    expect(sanitizeConsoleSettingsData({ version: 1, general: { experiments: { computerUse: true } } }).general?.experiments?.computerUseRemotePreview).toBe(true);
    const remote = createRouterHarness({ local: false, general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, computerUse: true } }, body: { experiments: { computerUseRemotePreview: false } } });
    await remote.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(remote.writes[0]).toEqual({ status: 403, body: { error: "computer_use_local_only" } });
    expect(remote.updateCalls).toBe(0);
    const local = createRouterHarness({ installation: "missing", general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, computerUse: true } }, body: { experiments: { computerUseRemotePreview: false } } });
    await local.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    // 원격 보내기만 바꾸는 요청은 헬퍼 설치 확인을 거치지 않는다.
    expect(local.writes[0]?.status).toBe(200);
    expect(local.currentGeneral()?.experiments?.computerUseRemotePreview).toBe(false);
    // 이 키를 모르는 옛 클라이언트의 저장이 꺼둔 값을 켜짐으로 되돌리지 않는다.
    local.setBody({ experiments: { taskforce: true } });
    await local.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(local.currentGeneral()?.experiments?.computerUseRemotePreview).toBe(false);
    // 같은 값을 다시 보내는 원격 저장(바꾸지 않음)은 막지 않는다.
    const unchanged = createRouterHarness({ local: false, general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS } }, body: { experiments: { computerUseRemotePreview: true } } });
    await unchanged.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(unchanged.writes[0]?.status).toBe(200);
    const invalid = createRouterHarness({ body: { experiments: { computerUseRemotePreview: "no" } } });
    await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalid.writes[0]?.status).toBe(400);
  });

  it("keeps TaskForce always enabled across missing defaults, legacy false on disk, and old-client false saves", async () => {
    expect(DEFAULT_EXPERIMENT_SETTINGS.taskforce).toBe(true);
    expect(resolveExperimentSettings(undefined).taskforce).toBe(true);
    expect(resolveExperimentSettings({}).taskforce).toBe(true);
    expect(resolveExperimentSettings({ taskforce: false }).taskforce).toBe(true);
    expect(sanitizeConsoleSettingsData({ version: 1, general: { experiments: { taskforce: false } } }).general?.experiments?.taskforce).toBe(true);

    const missing = createRouterHarness({});
    expect(readExperimentSettings(missing.store).taskforce).toBe(true);
    await missing.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]?.body).toMatchObject({ experiments: { taskforce: true } });

    const legacyDisk = createRouterHarness({
      general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, taskforce: false } },
      body: { experiments: { taskforce: false } },
    });
    expect(readExperimentSettings(legacyDisk.store).taskforce).toBe(true);
    await legacyDisk.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyDisk.writes[0]?.body).toMatchObject({ experiments: { taskforce: true } });

    await legacyDisk.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyDisk.writes[1]?.status).toBe(200);
    expect(legacyDisk.writes[1]?.body).toMatchObject({ state: { experiments: { taskforce: true } } });
    expect(legacyDisk.currentGeneral()?.experiments?.taskforce).toBe(true);

    const invalid = createRouterHarness({ body: { experiments: { taskforce: "no" } } });
    await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalid.writes[0]).toEqual({ status: 400, body: { error: "invalid_experiments" } });
    expect(invalid.updateCalls).toBe(0);
  });

  it("keeps the objectives board experiment off by default and never resets it from a request that omits the key", async () => {
    expect(DEFAULT_EXPERIMENT_SETTINGS.commandBoard).toBe(false);
    expect(sanitizeConsoleSettingsData({ version: 1, general: { experiments: { taskforce: true } } }).general?.experiments?.commandBoard).toBe(false);
    const on = createRouterHarness({ general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS } }, body: { experiments: { commandBoard: true } } });
    await on.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(on.writes[0]?.status).toBe(200);
    expect(on.currentGeneral()?.experiments?.commandBoard).toBe(true);
    // 이 키를 모르는 옛 클라이언트의 저장이 켜 둔 보드를 끄지 않는다.
    on.setBody({ experiments: { taskforce: true } });
    await on.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(on.currentGeneral()?.experiments?.commandBoard).toBe(true);
    on.setBody({ experiments: { commandBoard: false } });
    await on.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(on.currentGeneral()?.experiments?.commandBoard).toBe(false);
    const invalid = createRouterHarness({ body: { experiments: { commandBoard: "yes" } } });
    await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalid.writes[0]?.status).toBe(400);
  });

  it("keeps The World experiment off by default, preserves opt-in across partial saves, and gates its metrics route", async () => {
    expect(DEFAULT_EXPERIMENT_SETTINGS.theWorld).toBe(false);
    expect(sanitizeConsoleSettingsData({ version: 1, general: {} }).general?.experiments).toBeUndefined();

    const settings = createRouterHarness({ body: { experiments: { theWorld: true } } });
    await settings.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(settings.writes[0]?.body).toMatchObject({ experiments: { theWorld: false } });

    let listedCount = 0;
    const worldWrites: WriteJsonCall[] = [];
    const worldFeature = createTheWorldFeature({
      isEnabled: () => settings.currentGeneral()?.experiments?.theWorld === true,
      listCommodoreTheaters: () => {
        listedCount += 1;
        return [];
      },
      http: {
        writeJson: (_res, status, body) => {
          worldWrites.push({ status, body });
        },
        readJsonBody: async () => null,
        securityHeaders: () => ({}),
      },
      security: {
        validateHost: () => true,
        isTerminalAuthorized: () => true,
        isLockAuthorized: () => true,
        isWriteAdmitted: () => true,
        expectedOrigin: () => "http://127.0.0.1",
      },
    });
    const metricsRoute = worldFeature.routes[0]!;

    await metricsRoute.handler({ req: jsonReq("GET"), res: res(), pathname: THE_WORLD_METRICS_PATH });
    expect(worldWrites[0]).toEqual({ status: 403, body: { error: "the_world_disabled" } });
    expect(listedCount).toBe(0);

    await settings.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(settings.writes[1]?.status).toBe(200);
    expect(settings.currentGeneral()?.experiments?.theWorld).toBe(true);

    // Partial experiment updates that omit `theWorld` must not reset the opted-in value.
    settings.setBody({ experiments: { taskforce: true } });
    await settings.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(settings.writes[2]?.status).toBe(200);
    expect(settings.currentGeneral()?.experiments?.theWorld).toBe(true);

    await metricsRoute.handler({ req: jsonReq("GET"), res: res(), pathname: THE_WORLD_METRICS_PATH });
    expect(worldWrites[1]?.status).toBe(200);
    expect(worldWrites[1]?.body).toMatchObject({ metrics: {} });
    expect(listedCount).toBe(1);

    const invalidWorld = createRouterHarness({ body: { experiments: { theWorld: "yes" } } });
    await invalidWorld.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalidWorld.writes[0]?.status).toBe(400);
    worldFeature.dispose();
  });

  it("enforces explicit confirmation, theater ownership, and reload persistence for The World joint campaigns and playbooks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-campaigns-test-"));
    try {
      let enabled = false;
      let nextBody: unknown = null;
      const writes: WriteJsonCall[] = [];
      const createdCalls: Array<{ commodoreId: string; theaterId: string; title: string; note: string }> = [];

      const makeFeature = () => createTheWorldFeature({
        isEnabled: () => enabled,
        listCommodoreTheaters: () => [],
        storageDir: tmpDir,
        listOwnedTheaterIds: (commodoreId) => (commodoreId === "cmdr-a" ? ["th-shared", "th-a"] : ["th-shared"]),
        createCampaignObjective: async (input) => {
          createdCalls.push({
            commodoreId: input.commodoreId,
            theaterId: input.theaterId,
            title: input.title,
            note: input.note,
          });
          return {
            id: `obj-${createdCalls.length}`,
            commodoreId: input.commodoreId,
            theaterId: input.theaterId,
            title: input.title,
          };
        },
        http: {
          writeJson: (_res, status, body) => { writes.push({ status, body }); },
          readJsonBody: async <T,>() => nextBody as T,
          securityHeaders: () => ({}),
        },
        security: {
          validateHost: () => true,
          isTerminalAuthorized: () => true,
          isLockAuthorized: () => true,
          isWriteAdmitted: () => true,
          expectedOrigin: () => "http://127.0.0.1",
        },
      });

      const feature = makeFeature();
      const route = (pathname: string) => feature.routes.find((r) => r.path === pathname)!;

      // Feature disabled blocks campaign endpoints.
      await route(THE_WORLD_CAMPAIGNS_PATH).handler({ req: jsonReq("GET"), res: res(), pathname: THE_WORLD_CAMPAIGNS_PATH });
      expect(writes.at(-1)).toEqual({ status: 403, body: { error: "the_world_disabled" } });

      enabled = true;
      // 1. Draft save must persist without creating any objective.
      nextBody = {
        title: "릴리스 전 동시 점검",
        summary: "공유 구역 동기화",
        sourceKind: "roundtable",
        sourceId: "tf-1",
        sourceLabel: "원탁 회의",
        executionMode: "sequential",
        slots: [
          { commodoreId: "cmdr-a", theaterId: "th-shared", theaterLabel: "orbit-gateway", role: "API 검증", objectiveTitle: "게이트웨이 회귀 점검", briefSummary: "계약 확인", stage: 1 },
          { commodoreId: "cmdr-b", theaterId: "th-shared", theaterLabel: "orbit-gateway", role: "UI 검증", objectiveTitle: "화면 정합성 확인", briefSummary: "1단계 후 점검", stage: 2 },
        ],
      };
      await route(THE_WORLD_CAMPAIGNS_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGNS_PATH });
      expect(writes.at(-1)?.status).toBe(200);
      const savedDraft = (writes.at(-1)?.body as { campaign: { id: string; revision: number; status: string; slots: Array<{ objectiveId: string | null }> } }).campaign;
      expect(savedDraft.status).toBe("draft");
      expect(savedDraft.slots.every((s) => s.objectiveId === null)).toBe(true);
      expect(createdCalls).toHaveLength(0);

      // 2. Unconfirmed or stale-revision dispatch is refused with 0 objectives created.
      nextBody = { campaignId: savedDraft.id, revision: savedDraft.revision, expectedSlotCount: 2, confirmed: false };
      await route(THE_WORLD_CAMPAIGN_DISPATCH_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGN_DISPATCH_PATH });
      expect(writes.at(-1)).toEqual({ status: 400, body: { error: "confirmation_required" } });
      expect(createdCalls).toHaveLength(0);

      nextBody = { campaignId: savedDraft.id, revision: savedDraft.revision + 9, expectedSlotCount: 2, confirmed: true };
      await route(THE_WORLD_CAMPAIGN_DISPATCH_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGN_DISPATCH_PATH });
      expect(writes.at(-1)?.status).toBe(409);
      expect(createdCalls).toHaveLength(0);

      // 3. Explicit confirmed dispatch creates dormant objectives and blocks duplicate dispatch.
      nextBody = { campaignId: savedDraft.id, revision: savedDraft.revision, expectedSlotCount: 2, confirmed: true, language: "ko" };
      await route(THE_WORLD_CAMPAIGN_DISPATCH_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGN_DISPATCH_PATH });
      expect(writes.at(-1)?.status).toBe(200);
      expect(createdCalls).toHaveLength(2);
      expect(createdCalls[1]?.note).toContain("순차 진행 안내");
      const dispatched = (writes.at(-1)?.body as { campaign: { id: string; status: string; slots: Array<{ objectiveId: string | null }> } }).campaign;
      expect(dispatched.status).toBe("active");
      expect(dispatched.slots.map((s) => s.objectiveId)).toEqual(["obj-1", "obj-2"]);

      // Duplicate dispatch refused.
      await route(THE_WORLD_CAMPAIGN_DISPATCH_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGN_DISPATCH_PATH });
      expect(writes.at(-1)).toEqual({ status: 409, body: { error: "campaign_not_draft" } });
      expect(createdCalls).toHaveLength(2);

      // 4. Playbook save + campaign status update persist across a fresh store reload.
      nextBody = {
        action: "save",
        name: "릴리스 2인 템플릿",
        description: "공유 구역 점검용",
        executionMode: "parallel",
        slots: [
          { commodoreId: "cmdr-a", theaterId: "th-shared", theaterLabel: "orbit-gateway", role: "API", objectiveTitle: "API 점검", briefSummary: "점검", stage: 1 },
        ],
      };
      await route(THE_WORLD_PLAYBOOKS_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_PLAYBOOKS_PATH });
      expect(writes.at(-1)?.status).toBe(200);

      nextBody = { campaignId: dispatched.id, action: "complete" };
      await route(THE_WORLD_CAMPAIGN_STATUS_PATH).handler({ req: jsonReq("POST"), res: res(), pathname: THE_WORLD_CAMPAIGN_STATUS_PATH });
      expect(writes.at(-1)?.status).toBe(200);
      feature.dispose();

      // Reload from disk in a fresh instance.
      const reloaded = makeFeature();
      const reloadedRoute = reloaded.routes.find((r) => r.path === THE_WORLD_CAMPAIGNS_PATH)!;
      await reloadedRoute.handler({ req: jsonReq("GET"), res: res(), pathname: THE_WORLD_CAMPAIGNS_PATH });
      expect(writes.at(-1)?.status).toBe(200);
      const persisted = writes.at(-1)?.body as { campaigns: Array<{ id: string; status: string }>; playbooks: Array<{ name: string }> };
      expect(persisted.campaigns[0]?.id).toBe(dispatched.id);
      expect(persisted.campaigns[0]?.status).toBe("completed");
      expect(persisted.playbooks[0]?.name).toBe("릴리스 2인 템플릿");
      reloaded.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("migrates retired theme ids to dark/light on stored reads and PUT bodies", async () => {
    // 테마가 다크·라이트 둘로 줄었다. 퇴역 id는 거부하지 않고 극성대로 옮겨야 업그레이드 직후 저장값과 낡은 화면이 모두 산다.
    expect(sanitizeConsoleSettingsData({ version: 1, general: { theme: "maritime" } }).general?.theme).toBe("dark");
    expect(sanitizeConsoleSettingsData({ version: 1, general: { theme: "whites" } }).general?.theme).toBe("light");
    const changed: string[] = [];
    const harness = createRouterHarness({ body: { theme: "carbon" }, onThemeChanged: (theme) => { changed.push(theme); } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.writes[0]?.body).toMatchObject({ state: { theme: "dark" } });
    expect(harness.currentGeneral()?.theme).toBe("dark");
    expect(changed).toEqual(["dark"]);
    harness.setBody({ theme: "sepia" });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.writes[1]).toMatchObject({ status: 400, body: { error: "invalid_theme" } });
  });

  it("stores archive retention only as an integer in 1..365 or null and keeps a rejected write unchanged", async () => {
    expect(sanitizeConsoleSettingsData({ version: 1, general: {} }).general?.archiveRetentionDays).toBeUndefined();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 0 } }).general?.archiveRetentionDays).toBeUndefined();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 366 } }).general?.archiveRetentionDays).toBeUndefined();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 1.5 } }).general?.archiveRetentionDays).toBeUndefined();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: "30" } }).general?.archiveRetentionDays).toBeUndefined();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: null } }).general?.archiveRetentionDays).toBeNull();
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 1 } }).general?.archiveRetentionDays).toBe(1);
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 14 } }).general?.archiveRetentionDays).toBe(14);
    expect(sanitizeConsoleSettingsData({ version: 1, general: { archiveRetentionDays: 365 } }).general?.archiveRetentionDays).toBe(365);

    const missing = createRouterHarness({});
    await missing.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]?.body).toMatchObject({ archiveRetentionDays: null });

    for (const rejected of [0, -1, 1.5, 366, "30"]) {
      const invalid = createRouterHarness({ general: { archiveRetentionDays: 30 }, body: { archiveRetentionDays: rejected } });
      await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
      expect(invalid.writes[0]).toEqual({ status: 400, body: { error: "invalid_archive_retention_days" } });
      expect(invalid.updateCalls).toBe(0);
      expect(invalid.currentGeneral()?.archiveRetentionDays).toBe(30);
    }

    const harness = createRouterHarness({ body: { archiveRetentionDays: 1 } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.archiveRetentionDays).toBe(1);
    expect(harness.writes[0]?.body).toMatchObject({ state: { archiveRetentionDays: 1 } });
    harness.setBody({ archiveRetentionDays: 3 });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.archiveRetentionDays).toBe(3);
    harness.setBody({ archiveRetentionDays: 14 });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.archiveRetentionDays).toBe(14);
    harness.setBody({ theme: "light" });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.archiveRetentionDays).toBe(14);
    harness.setBody({ archiveRetentionDays: null });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.archiveRetentionDays).toBeNull();
    expect(harness.writes.at(-1)?.body).toMatchObject({ state: { archiveRetentionDays: null } });
  });

  it("round-trips the composer chip expansion preference with collapsed as the absent default", async () => {
    // 입력 캡슐의 칩 줄 표시 선호는 서버 전역 설정 하나다. 없는 화면은 접힘이고, 저장 실패·거절은 이전 값을 지킨다.
    const missing = createRouterHarness({});
    await missing.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]?.body).toMatchObject({ commodoreComposerChipsExpanded: false });

    const rejected = createRouterHarness({ general: { commodoreComposerChipsExpanded: true }, body: { commodoreComposerChipsExpanded: "yes" } });
    await rejected.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(rejected.writes[0]).toEqual({ status: 400, body: { error: "invalid_commodore_composer_chips_expanded" } });
    expect(rejected.currentGeneral()?.commodoreComposerChipsExpanded).toBe(true);

    const harness = createRouterHarness({ body: { commodoreComposerChipsExpanded: true } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.commodoreComposerChipsExpanded).toBe(true);
    expect(harness.writes[0]?.body).toMatchObject({ state: { commodoreComposerChipsExpanded: true } });
    harness.setBody({ commodoreComposerChipsExpanded: false });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.commodoreComposerChipsExpanded).toBe(false);
    expect(harness.writes[1]?.body).toMatchObject({ state: { commodoreComposerChipsExpanded: false } });
  });

  it("round-trips avatarFuzz with 1.05 as the absent default and rejects out-of-range inputs", async () => {
    const absent = createRouterHarness();
    await absent.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(absent.writes[0]?.body).toMatchObject({ avatarFuzz: 1.05 });

    const rejected = createRouterHarness({ general: { avatarFuzz: 0.75 }, body: { avatarFuzz: 2 } });
    await rejected.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(rejected.writes[0]).toEqual({ status: 400, body: { error: "invalid_avatar_fuzz" } });
    expect(rejected.currentGeneral()?.avatarFuzz).toBe(0.75);

    const harness = createRouterHarness({ body: { avatarFuzz: 0.35 } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.avatarFuzz).toBe(0.35);
    expect(harness.writes[0]?.body).toMatchObject({ state: { avatarFuzz: 0.35 } });
  });

  it("migrates reduceMotion/calmAvatars into lightMotion and writes only lightMotion", async () => {
    const cases: ReadonlyArray<readonly [ConsoleGeneralSettings, boolean]> = [
      [{}, false],
      [{ reduceMotion: true }, true],
      [{ calmAvatars: true }, true],
      [{ reduceMotion: false, calmAvatars: false }, false],
      [{ reduceMotion: true, lightMotion: false }, false],
      [{ calmAvatars: false, lightMotion: true }, true],
    ];
    for (const [general, expected] of cases) {
      const harness = createRouterHarness({ general });
      await harness.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
      expect(harness.writes[0]?.body).toMatchObject({ lightMotion: expected });
      expect(harness.writes[0]?.body).not.toHaveProperty("reduceMotion");
      expect(harness.writes[0]?.body).not.toHaveProperty("calmAvatars");
    }

    const rejected = createRouterHarness({ general: { lightMotion: true }, body: { lightMotion: "yes" } });
    await rejected.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(rejected.writes[0]).toEqual({ status: 400, body: { error: "invalid_light_motion" } });

    // 이전 값이 켜져 있어도 새로 끄면 lightMotion=false가 이긴다.
    const harness = createRouterHarness({ general: { reduceMotion: true, calmAvatars: true }, body: { lightMotion: false } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.lightMotion).toBe(false);
    expect(harness.writes[0]?.body).toMatchObject({ state: { lightMotion: false } });
  });

  it("PUT /global-settings rejects unauthorized requests with 401", async () => {
    const harness = createRouterHarness({ authorized: false, body: { theme: "dark" } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.writes[0]?.status).toBe(401);
    expect(harness.updateCalls).toBe(0);
  });

  it("marks companion appearance invalidation header ONLY when avatarFuzz persisted value actually changes", async () => {
    const captureRes = () => {
      const headers = new Map<string, string>();
      return {
        headers,
        res: {
          setHeader(name: string, value: string) {
            headers.set(name.toLowerCase(), value);
          },
        } as unknown as http.ServerResponse,
      };
    };
    const headerKey = COMPANION_APPEARANCE_INVALIDATED_HEADER.toLowerCase();
    const harness = createRouterHarness();

    // Unset effective default (1.05) written as 1.05 -> no-op, no header.
    harness.setBody({ avatarFuzz: 1.05 });
    const sameDefault = captureRes();
    await harness.router({ req: jsonReq("PUT"), res: sameDefault.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect(sameDefault.headers.get(headerKey)).toBeUndefined();

    // Actual change (1.05 -> 0.4) -> marks "avatarFuzz".
    harness.setBody({ avatarFuzz: 0.4 });
    const changed = captureRes();
    await harness.router({ req: jsonReq("PUT"), res: changed.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect(changed.headers.get(headerKey)).toBe("avatarFuzz");

    // Re-writing the same persisted value (0.4 -> 0.4) -> no header.
    harness.setBody({ avatarFuzz: 0.4 });
    const sameAgain = captureRes();
    await harness.router({ req: jsonReq("PUT"), res: sameAgain.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect(sameAgain.headers.get(headerKey)).toBeUndefined();

    // Unrelated settings write -> no header.
    harness.setBody({ theme: "light", lightMotion: true });
    const unrelated = captureRes();
    await harness.router({ req: jsonReq("PUT"), res: unrelated.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect(unrelated.headers.get(headerKey)).toBeUndefined();

    // Invalid value (400) & GET read -> no header.
    harness.setBody({ avatarFuzz: 9.9 });
    const invalid = captureRes();
    await harness.router({ req: jsonReq("PUT"), res: invalid.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(400);
    expect(invalid.headers.get(headerKey)).toBeUndefined();

    const readRes = captureRes();
    await harness.router({ req: req("GET"), res: readRes.res, pathname: "/api/v1/settings/global" });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect(readRes.headers.get(headerKey)).toBeUndefined();

    // Unauthorized write (401) -> no header.
    const unauthorizedHarness = createRouterHarness({ authorized: false, body: { avatarFuzz: 0.8 } });
    const unauthorizedRes = captureRes();
    await unauthorizedHarness.router({ req: jsonReq("PUT"), res: unauthorizedRes.res, pathname: "/api/v1/settings/global" });
    expect(unauthorizedHarness.writes.at(-1)?.status).toBe(401);
    expect(unauthorizedRes.headers.get(headerKey)).toBeUndefined();
  });
});

function createRouterHarness(options: RouterHarnessOptions = {}) {
  const writes: WriteJsonCall[] = [];
  let body = options.body;
  let data: ConsoleSettingsData = { version: 1, general: { remoteAccess: DEFAULT_REMOTE_ACCESS, ...options.general }, quota: options.quota };
  let updateCalls = 0;
  const store: Parameters<typeof createGlobalSettingsRouter>[0]["consoleSettingsStore"] = {
      path: "/fake/settings.json",
      load: () => data,
      save: (next) => { data = next; },
      update: (mutate) => { updateCalls += 1; data = mutate(data) ?? data; return data; },
    };
  const router = createGlobalSettingsRouter({
    consoleSettingsStore: store,
    isAuthorized: () => options.authorized ?? true,
    isRemoteAccessOwner: () => options.local ?? true,
    computerUseAvailability: async () => options.installation ?? "available",
    onThemeChanged: options.onThemeChanged,
    onRemoteAccessChanged: options.onRemoteAccessChanged,
    readJsonBody: async () => (options.bodyNull ? null : (body ?? {})) as never,
    writeJson: (_res, status, body) => { writes.push({ status, body }); },
  });
  return { router, writes, store, setBody: (next: unknown) => { body = next; }, currentData: () => data, currentGeneral: () => data.general, get updateCalls() { return updateCalls; } };
}

function req(method: string, contentType?: string): http.IncomingMessage {
  return { method, headers: contentType ? { "content-type": contentType } : {} } as unknown as http.IncomingMessage;
}

function jsonReq(method: string): http.IncomingMessage {
  return req(method, "application/json");
}

function res(): http.ServerResponse {
  return {} as unknown as http.ServerResponse;
}
