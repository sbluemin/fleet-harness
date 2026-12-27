import type http from "node:http";

import { describe, expect, it } from "vitest";

import { createGlobalSettingsRouter, createSettingsDocumentRouter, readExperimentSettings, sanitizeConsoleSettingsData } from "../features/settings/host/settings-domain.js";
import type { ConsoleSettingsData, ConsoleGeneralSettings } from "../features/settings/host/settings-domain.js";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { DEFAULT_EXPERIMENT_SETTINGS, resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { COMPANION_APPEARANCE_INVALIDATED_HEADER } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { createTheWorldFeature } from "../features/the-world/host/index.js";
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
  readonly onMotionChanged?: (motion: { readonly lightMotion: boolean; readonly lowerUnfocusedFrameRate: boolean }) => void;
  readonly onRemoteAccessChanged?: (change: { readonly previous: ConsoleGeneralSettings["remoteAccess"] & {}; readonly next: ConsoleGeneralSettings["remoteAccess"] & {} }) => void;
}

describe("global settings routes", () => {
  it("drops retired execution settings on load and serves only /api/v1/settings/quota while deriving read-only UI font defaults", async () => {
    const harness = createRouterHarness({
      general: { uiFont: { source: "system", familyName: "Inter", size: 16 } },
      quota: { toolbarProviders: ["codex", "retired-provider", "claude"], providerOrder: ["retired-provider", "codex"], extra: true },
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
    expect(await docRouter({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/quota" })).toBe(true);
    expect(docWrites[0]).toEqual({ status: 200, body: { value: { toolbarProviders: ["codex", "claude"], providerOrder: ["codex"], extra: true } } });
    expect(harness.currentData().quota).toEqual({ toolbarProviders: ["codex", "retired-provider", "claude"], providerOrder: ["retired-provider", "codex"], extra: true });
    expect(harness.updateCalls).toBe(0);
    expect(await docRouter({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/quota" })).toBe(true);
    expect(docWrites[1]).toEqual({ status: 200, body: { value: { toolbarProviders: ["claude", "codex"] } } });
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

  it("defaults Computer Use to on, preserves saved choices and reserves changes to the local owner", async () => {
    const defaults = { computerUse: true, computerUseRemotePreview: true };
    expect(resolveExperimentSettings({})).toMatchObject(defaults);
    const local = createRouterHarness({ body: { experiments: { computerUse: false } } });
    await local.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(local.writes[0]?.body).toMatchObject({ experiments: defaults });
    await local.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(local.currentGeneral()?.experiments?.computerUse).toBe(false);

    const retiredSelector = "computerUse" + "Backend";
    const saved = { computerUse: false, computerUseRemotePreview: false };
    const stored = sanitizeConsoleSettingsData({ version: 1, general: { experiments: { ...saved, [retiredSelector]: "retired" } } });
    expect(stored.general?.experiments).toMatchObject(saved);
    expect(stored.general?.experiments).not.toHaveProperty(retiredSelector);
    const remote = createRouterHarness({ local: false, installation: "unsupported", general: stored.general, body: { experiments: { [retiredSelector]: "retired" } } });
    await remote.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(remote.writes[0]?.status).toBe(200);
    expect(remote.currentGeneral()?.experiments).toMatchObject(saved);
    expect(remote.currentGeneral()?.experiments).not.toHaveProperty(retiredSelector);

    const enable = { experiments: { computerUse: true } };
    const updates = remote.updateCalls;
    remote.setBody(enable);
    await remote.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(remote.writes[1]).toEqual({ status: 403, body: { error: "computer_use_local_only" } });
    expect(remote.updateCalls).toBe(updates);
    const missing = createRouterHarness({ installation: "missing", general: stored.general, body: enable });
    await missing.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]).toMatchObject({ status: 409, body: { error: "computer_use_install_required" } });
    expect(missing.updateCalls).toBe(0);
    local.setBody(enable);
    await local.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(local.currentGeneral()?.experiments?.computerUse).toBe(true);
  });

  it("rejects invalid aide effort", async () => {
    // 보조 AI 강도는 Agent SDK 사다리 안의 값만 받고, 하네스 센티넬 ultra는 거절한다.
    const ultra = createRouterHarness({ body: { experiments: { commodoreEffort: "ultra" } } });
    await ultra.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(ultra.writes[0]?.status).toBe(400);
  });

  it("keeps remote window previews on by default, lets only the host turn them off, and never resets an omitted value", async () => {
    // 결정 8cd1a62d: 원격 기기와 창 미리보기 공유는 기본 켜짐이고 호스트에서만 바꾼다.
    expect(sanitizeConsoleSettingsData({ version: 1, general: { experiments: { computerUse: true } } }).general?.experiments?.computerUseRemotePreview).toBe(true);
    const remote = createRouterHarness({ local: false, body: { experiments: { computerUseRemotePreview: false } } });
    await remote.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(remote.writes[0]).toEqual({ status: 403, body: { error: "computer_use_local_only" } });
    expect(remote.updateCalls).toBe(0);
    const local = createRouterHarness({ installation: "missing", body: { experiments: { computerUseRemotePreview: false } } });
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

  it("keeps Flow (commandBoard) always enabled across missing defaults, legacy false on disk, and old-client false saves", async () => {
    expect(DEFAULT_EXPERIMENT_SETTINGS.commandBoard).toBe(true);
    expect(resolveExperimentSettings(undefined).commandBoard).toBe(true);
    expect(resolveExperimentSettings({}).commandBoard).toBe(true);
    expect(resolveExperimentSettings({ commandBoard: false }).commandBoard).toBe(true);
    expect(sanitizeConsoleSettingsData({ version: 1, general: { experiments: { commandBoard: false } } }).general?.experiments?.commandBoard).toBe(true);

    const missing = createRouterHarness({});
    expect(readExperimentSettings(missing.store).commandBoard).toBe(true);
    await missing.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]?.body).toMatchObject({ experiments: { commandBoard: true } });

    const legacyDisk = createRouterHarness({
      general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commandBoard: false } },
      body: { experiments: { commandBoard: false } },
    });
    expect(readExperimentSettings(legacyDisk.store).commandBoard).toBe(true);
    await legacyDisk.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyDisk.writes[0]?.body).toMatchObject({ experiments: { commandBoard: true } });

    await legacyDisk.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyDisk.writes[1]?.status).toBe(200);
    expect(legacyDisk.writes[1]?.body).toMatchObject({ state: { experiments: { commandBoard: true } } });
    expect(legacyDisk.currentGeneral()?.experiments?.commandBoard).toBe(true);

    const invalid = createRouterHarness({ body: { experiments: { commandBoard: "yes" } } });
    await invalid.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalid.writes[0]).toEqual({ status: 400, body: { error: "invalid_experiments" } });
    expect(invalid.updateCalls).toBe(0);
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

  it("ignores stored Admiral opt-outs and rejects non-boolean input", async () => {
    const stored = sanitizeConsoleSettingsData({ version: 1, general: { experiments: { admiral: false } } });
    expect(sanitizeConsoleSettingsData(stored).admiralPausePending).toBe(true);
    const settings = createRouterHarness({ general: { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: false } } });
    await settings.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(settings.writes[0]?.body).toMatchObject({ experiments: { admiral: true } });

    const invalidAdmiral = createRouterHarness({ body: { experiments: { admiral: "yes" } } });
    await invalidAdmiral.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(invalidAdmiral.writes[0]).toEqual({ status: 400, body: { error: "invalid_experiments" } });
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

  it("round-trips the commodore chat width with full as the absent default and rejects retired adaptive inputs", async () => {
    // 사령관 대화 폭은 서버 전역 설정의 기기별 표시 값(`full` | `narrow`)이다. 부재·구 저장값(`adaptive`)은 기본(`full`)으로 복원되고, 잘못된 입력은 거절한다.
    const missing = createRouterHarness({});
    await missing.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(missing.writes[0]?.body).toMatchObject({ commodoreChatWidth: "full" });

    const sanitizedLegacy = sanitizeConsoleSettingsData({
      version: 1,
      general: { commodoreChatWidth: "adaptive" },
    });
    expect(sanitizedLegacy.general).not.toHaveProperty("commodoreChatWidth");

    const legacyRead = createRouterHarness({ general: { commodoreChatWidth: "adaptive" as never } });
    await legacyRead.router({ req: jsonReq("GET"), res: res(), pathname: "/api/v1/settings/global" });
    expect(legacyRead.writes[0]?.body).toMatchObject({ commodoreChatWidth: "full" });

    for (const invalid of ["adaptive", "wide"]) {
      const rejected = createRouterHarness({ general: { commodoreChatWidth: "narrow" }, body: { commodoreChatWidth: invalid } });
      await rejected.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
      expect(rejected.writes[0]).toEqual({ status: 400, body: { error: "invalid_commodore_chat_width" } });
      expect(rejected.currentGeneral()?.commodoreChatWidth).toBe("narrow");
    }

    const harness = createRouterHarness({ body: { commodoreChatWidth: "narrow" } });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.commodoreChatWidth).toBe("narrow");
    expect(harness.writes[0]?.body).toMatchObject({ state: { commodoreChatWidth: "narrow" } });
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
    const motionEvents: Array<{ lightMotion: boolean; lowerUnfocusedFrameRate: boolean }> = [];
    const harness = createRouterHarness({
      general: { reduceMotion: true, calmAvatars: true, lowerUnfocusedFrameRate: false },
      body: { lightMotion: false },
      onMotionChanged: (motion) => { motionEvents.push(motion); },
    });
    await harness.router({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/settings/global" });
    expect(harness.currentGeneral()?.lightMotion).toBe(false);
    expect(harness.writes[0]?.body).toMatchObject({ state: { lightMotion: false } });
    expect(motionEvents).toEqual([{ lightMotion: false, lowerUnfocusedFrameRate: false }]);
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
    onMotionChanged: options.onMotionChanged,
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
