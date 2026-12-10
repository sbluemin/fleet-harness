import { claudeGatewayModelPolicy } from "@fleet-console/ai-gateway";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

// 자식 프로세스를 띄우지 않는다. 검증 대상은 spawn 직전까지의 조립과 거부다.
const runVendorQuery = vi.fn();
const runVendorSession = vi.fn();
let vendorClose: () => void = () => {};
let allowLoadedAmbientMcpImpl: (excludeServerNames: ReadonlySet<string>) => Promise<void> = async () => {};
vi.mock("../../foundation/agent-runtime/src/claude/vendor-sdk.js", () => ({
  runVendorQuery: (input: unknown) => {
    runVendorQuery(input);
    return {
      [Symbol.asyncIterator]: async function* () {
        yield { type: "result", subtype: "success" };
      },
      close: () => vendorClose(),
    };
  },
  runVendorSession: (input: unknown) => {
    runVendorSession(input);
    return {
      // 세션 스트림은 스스로 끝나지 않는다 — close가 유일한 종점이다.
      [Symbol.asyncIterator]: async function* () {
        await new Promise<void>(() => undefined);
      },
      send: vi.fn(),
      interrupt: vi.fn(async () => {}),
      stopTask: vi.fn(async () => {}),
      backgroundTasks: vi.fn(async () => true),
      getContextUsage: vi.fn(async () => null),
      allowLoadedAmbientMcp: (excludeServerNames: ReadonlySet<string>) => allowLoadedAmbientMcpImpl(excludeServerNames),
      close: () => vendorClose(),
    };
  },
  defineVendorTool: vi.fn(),
  createVendorMcpServer: vi.fn(),
}));

const { createClaudeGatewaySdk } = await import("../../foundation/agent-runtime/src/claude/sdk.js");

const BASE_URL = "http://127.0.0.1:43210/api/v1/ai-gateway";
const LUNA = "claude-gateway--codex--gpt-6-luna";
const SOL = "claude-gateway--codex--gpt-6.2-sol";

async function drain(run: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of run) { /* 스트림을 끝까지 읽어 실행 슬롯을 돌려준다 */ }
}

beforeEach(() => {
  runVendorQuery.mockClear();
  runVendorSession.mockClear();
  vendorClose = () => {};
});

describe("construction", () => {
  it("refuses a missing baseUrl rather than falling back to the public endpoint", async () => {
    await expect(createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: "", models: [LUNA] })).rejects.toThrow(/baseUrl is required/);
  });

  it("opens an explicitly selected official native connection without an endpoint override or cache write", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "fleet-sdk-default-profile-"));
    try {
      const configDir = path.join(dir, ".claude");
      const cache = path.join(configDir, "cache", "gateway-models.json");
      const config = { connection: "claude-default", modelPolicy: claudeGatewayModelPolicy, home: { kind: "shared", configDir } } as const;
      await mkdir(path.dirname(cache), { recursive: true });
      await writeFile(cache, "existing cache");
      await expect(createClaudeGatewaySdk({ ...config, models: [LUNA] })).rejects.toThrow(/shared home and native models/);
      await expect(createClaudeGatewaySdk({ ...config, models: ["opus[1m]"], home: { kind: "isolated" } })).rejects.toThrow(/shared home and native models/);
      const sdk = await createClaudeGatewaySdk({ ...config, models: ["opus[1m]"], env: {
        HOME: dir, ANTHROPIC_BASE_URL: "https://fixture.invalid", CLAUDE_CODE_CUSTOM_OAUTH_URL: "https://fixture.invalid",
        CLAUDE_CONFIG_DIR: "/fixture/instance", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
      } });
      try {
        const session = await sdk.openSession({ model: "opus[1m]", cwd: dir });
        const options = runVendorSession.mock.lastCall?.[0].options;
        expect(options).toMatchObject({ env: { HOME: dir }, settingSources: [], strictMcpConfig: true });
        for (const key of ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_CUSTOM_OAUTH_URL", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY"]) {
          expect(options.env).not.toHaveProperty(key);
        }
        session.close();
      } finally { await sdk.dispose(); }
      expect(await readFile(cache, "utf8")).toBe("existing cache");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("owns an isolated config directory", async () => {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA] });
    expect(existsSync(sdk.configDir)).toBe(true);
    expect(sdk.configDir).not.toContain(".claude");
    await sdk.dispose();
    expect(existsSync(sdk.configDir)).toBe(false);
  });
});

describe("turn assembly", () => {

  it("folds a throwing permission callback into a denial so the tool is never left parked", async () => {
    const executablePath = path.resolve("host-selected-claude");
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA], executablePath });
    await drain(await sdk.startTurn({
      prompt: "hi",
      model: LUNA,
      additionalDirectories: [path.resolve("project-a"), path.resolve("project-b")],
      canUseTool: async () => { throw new Error("host blew up"); },
    }));
    const options = runVendorQuery.mock.calls[0]?.[0].options as Record<string, unknown>;
    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
    expect(options.additionalDirectories).toEqual([path.resolve("project-a"), path.resolve("project-b")]);
    const vendorCallback = options.canUseTool as (
      name: string,
      input: Record<string, unknown>,
      extras: Record<string, unknown>,
    ) => Promise<unknown>;
    // 예외를 그대로 올리면 vendor가 응답을 쓰지 못해 도구가 무기한 막힌다(park deadline 없음).
    await expect(vendorCallback("Bash", {}, { toolUseID: "t", signal: new AbortController().signal }))
      .resolves.toEqual({ behavior: "deny", message: "host blew up" });
    await sdk.dispose();
  });
});

// 명시한 스킬·메모리 정책이 vendor 설정으로 전달되고, 메모리는 상속 환경과 충돌해도 일치해야 한다.
it("relays explicit skill and memory policy while aligning the child memory environment", async () => {
  for (const enabled of [false, true]) {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA],
      autoMemoryEnabled: enabled, disableBundledSkills: true, skillOverrides: { "plugin-authoring": "off" }, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: enabled ? "1" : "0" } });
    try {
      const session = await sdk.openSession({ model: LUNA });
      expect(runVendorSession.mock.calls.at(-1)?.[0].options).toMatchObject({
        settings: { autoMemoryEnabled: enabled, disableBundledSkills: true, skillOverrides: { "plugin-authoring": "off" } },
        env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: enabled ? "0" : "1" },
        settingSources: [],
      });
      session.close();
    } finally { await sdk.dispose(); }
  }
});

it("forwards native launch denies without hooks and defaults Claude spawn depth to one", async () => {
  for (const override of [undefined, "0"]) {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA],
      env: override === undefined ? {} : { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: override } });
    try {
      const session = await sdk.openSession({ model: LUNA, resume: "transcript-id", disallowedTools: ["AskUserQuestion", "Agent", "Task"] });
      const options = runVendorSession.mock.calls.at(-1)?.[0].options;
      expect(options).toMatchObject({
        resume: "transcript-id", disallowedTools: ["AskUserQuestion", "Agent", "Task"],
        env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: override ?? "1" },
      });
      expect(options).not.toHaveProperty("hooks");
      session.close();
    } finally { await sdk.dispose(); }
  }
});

describe("fail-closed refusals", () => {

  it("refuses a second concurrent turn on one instance", async () => {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA] });
    const first = await sdk.startTurn({ prompt: "hi", model: LUNA });
    await expect(sdk.startTurn({ prompt: "hi", model: LUNA })).rejects.toThrow(/already running/);
    await drain(first);
    // 슬롯은 스트림 소진으로 돌아온다.
    await drain(await sdk.startTurn({ prompt: "hi", model: LUNA }));
    await sdk.dispose();
  });

  it("never spawns a session child once disposal lands during launch preparation", async () => {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA] });
    // 거절 처리를 dispose보다 먼저 붙인다 — dispose를 기다리는 사이 거절이 도착하면 미처리로 잡힌다.
    const refused = expect(sdk.openSession({ model: LUNA })).rejects.toThrow(/disposed/);
    await sdk.dispose();
    await refused;
    expect(runVendorSession).not.toHaveBeenCalled();
  });

  it("keeps the session usable without ambient grants when the control fails and closes the live child if disposed mid-RPC", async () => {
    const closed = vi.fn();
    vendorClose = closed;
    let seenExcluded: ReadonlySet<string> | undefined;
    allowLoadedAmbientMcpImpl = async (excluded) => {
      seenExcluded = excluded;
      throw new TypeError("control API unavailable");
    };
    const sdk1 = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA], allowAmbientMcpServers: true });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const live = await sdk1.openSession({
        model: LUNA,
        permissionMode: "dontAsk",
        mcpServers: { "fleet-commodore": { name: "fleet-commodore", __brand: "claude-gateway-mcp-server" } as never },
      });
      expect([...(seenExcluded ?? [])]).toEqual(["fleet-commodore"]);
      expect(warning).toHaveBeenCalledOnce();
      expect(closed).not.toHaveBeenCalled();
      live.close();
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
      allowLoadedAmbientMcpImpl = async () => {};
      await sdk1.dispose();
    }

    // openSession이 ambient MCP 제어 RPC를 기다리는 동안 dispose가 들어오면 살아 있는 자식을 즉시 접는다.
    closed.mockClear();
    let releaseRpc!: () => void;
    let enteredRpc!: () => void;
    const rpcStarted = new Promise<void>((resolve) => { enteredRpc = resolve; });
    allowLoadedAmbientMcpImpl = async () => {
      enteredRpc();
      await new Promise<void>((resolve) => { releaseRpc = resolve; });
    };
    const sdk2 = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA], allowAmbientMcpServers: true });
    try {
      const opening = expect(sdk2.openSession({ model: LUNA, permissionMode: "dontAsk" })).rejects.toThrow(/disposed/);
      await rpcStarted;
      await sdk2.dispose();
      expect(closed).toHaveBeenCalledTimes(1);
      releaseRpc();
      await opening;
    } finally {
      allowLoadedAmbientMcpImpl = async () => {};
    }
  });
});

describe("system prompt channel", () => {

  it("still refuses every unauthored instruction channel", async () => {
    const sdk = await createClaudeGatewaySdk({ modelPolicy: claudeGatewayModelPolicy, baseUrl: BASE_URL, models: [LUNA] });
    for (const key of ["agents", "hooks", "settingSources", "plugins", "extraArgs"]) {
      await expect(sdk.startTurn({ prompt: "hi", model: LUNA, [key]: {} } as never))
        .rejects.toThrow(new RegExp(key));
    }
    expect(runVendorQuery).not.toHaveBeenCalled();
    await sdk.dispose();
  });
});
