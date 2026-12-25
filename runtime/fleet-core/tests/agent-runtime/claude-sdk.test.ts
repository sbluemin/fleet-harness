import path from "node:path";
import v8 from "node:v8";

import { beforeEach, describe, expect, it, vi } from "vitest";

// 자식 프로세스를 띄우지 않는다. 검증 대상은 spawn 직전까지의 조립과 거부다.
const runVendorQuery = vi.fn();
const runVendorSession = vi.fn();
const vendorSend = vi.fn();
const supportedCommands = vi.fn();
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
      send: vendorSend,
      supportedCommands,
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

const { createClaudeSdk } = await import("../../foundation/agent-runtime/src/claude/sdk.js");

const { assertClaudeInput } = await import("../../foundation/agent-runtime/src/claude/input.js");

const MODEL = "claude-sonnet-5-5";
const home = { kind: "subscription", configDir: path.resolve("account") } as const;

async function drain(run: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of run) { /* 스트림을 끝까지 읽어 실행 슬롯을 돌려준다 */ }
}

beforeEach(() => {
  runVendorQuery.mockClear();
  runVendorSession.mockClear();
  vendorSend.mockClear();
  supportedCommands.mockReset();
  vendorClose = () => {};
});

describe("direct Claude sessions", () => {
  it("keeps account and key sessions isolated even when launched from an authenticated shell", async () => {
    const env = {
      CLAUDE_CONFIG_DIR: "parent", CLAUDE_SECURESTORAGE_CONFIG_DIR: "", CLAUDE_CODE_OAUTH_TOKEN: "parent",
      Claude_code_oauth_token_fd: "123", ANTHROPIC_API_KEY: "parent", anthropic_api_key: "parent",
      ANTHROPIC_AUTH_TOKEN: "parent", ANTHROPIC_BASE_URL: "https://example.invalid", ANTHROPIC_CUSTOM_HEADERS: "parent",
      CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_DISABLE_FAST_MODE: "0", OPENAI_API_KEY: "parent", GEMINI_API_KEY: "parent",
    };
    const configDir = path.resolve("api-key");
    const account = await createClaudeSdk({ home, models: [MODEL], env });
    const api = await createClaudeSdk({ home: { kind: "api-key", configDir, apiKey: "fixture-key" }, models: [MODEL], env });
    try {
      const plugin = path.resolve("commodore-plugins", "tool");
      await account.openSession({ model: MODEL, plugins: [{ path: plugin }] });
      await drain(await api.startTurn({ model: MODEL, prompt: "hi" }));
      const sub = runVendorSession.mock.calls[0]![0].options;
      const keyed = runVendorQuery.mock.calls[0]![0].options;
      for (const options of [sub, keyed]) {
        expect(options).toMatchObject({ model: MODEL, persistSession: false, settingSources: [] });
        expect(JSON.stringify(options.env)).not.toContain("parent");
        expect(options.env).not.toHaveProperty("CLAUDE_SECURESTORAGE_CONFIG_DIR");
        expect(options.env).not.toHaveProperty("CLAUDE_CODE_USE_BEDROCK");
        expect(options.env).not.toHaveProperty("Claude_code_oauth_token_fd");
        expect(options.env).not.toHaveProperty("ANTHROPIC_BASE_URL");
      }
      expect(sub.plugins).toEqual([{ type: "local", path: plugin }]);
      expect(sub.env.CLAUDE_CONFIG_DIR).toBe(home.configDir);
      expect(sub.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(keyed.env).toMatchObject({ CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_API_KEY: "fixture-key", CLAUDE_CODE_DISABLE_FAST_MODE: "1" });
      const { env: _env, ...outsideEnv } = keyed;
      expect(JSON.stringify(outsideEnv)).not.toContain("fixture-key");
      expect(env.ANTHROPIC_API_KEY).toBe("parent");
    } finally {
      await Promise.all([account.dispose(), api.dispose()]);
    }
  });

  it("refuses an ambiguous home or empty key rather than falling back to a login", async () => {
    await expect(createClaudeSdk({ home: { ...home, configDir: "relative" }, models: [MODEL] })).rejects.toThrow(/absolute/);
    await expect(createClaudeSdk({ home: { kind: "api-key", configDir: path.resolve("key"), apiKey: "" }, models: [MODEL] })).rejects.toThrow(/key/);
  });
});

it("routes a legacy skill alias on the first send without taking over an existing slash command", async () => {
  supportedCommands.mockResolvedValue([
    { name: "design:layout", aliases: ["layout", "design:page"] },
    { name: "1.0.0:layout", aliases: [] },
  ]);
  const sdk = await createClaudeSdk({ home, models: [MODEL] });
  try {
    const session = await sdk.openSession({
      model: MODEL,
      plugins: [{ path: path.resolve("design"), skillNamespaces: { current: "design", legacy: "1.0.0" } }],
    });
    session.send("/1.0.0:page  draft");
    session.send("/1.0.0:layout");
    expect(vendorSend.mock.calls.map(([text]) => text)).toEqual(["/design:layout  draft", "/1.0.0:layout"]);
    expect((await session.supportedCommands())?.[0]?.aliases).toEqual(["layout", "design:page", "1.0.0:page"]);
  } finally { await sdk.dispose(); }
});

describe("turn assembly", () => {

  it("folds a throwing permission callback into a denial so the tool is never left parked", async () => {
    const executablePath = path.resolve("host-selected-claude");
    const sdk = await createClaudeSdk({ home, models: [MODEL], executablePath });
    await drain(await sdk.startTurn({
      prompt: "hi",
      model: MODEL,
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
    const sdk = await createClaudeSdk({ home, models: [MODEL],
      autoMemoryEnabled: enabled, disableBundledSkills: true, skillOverrides: { "plugin-authoring": "off" }, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: enabled ? "1" : "0" } });
    try {
      const session = await sdk.openSession({ model: MODEL });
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
    const sdk = await createClaudeSdk({ home, models: [MODEL],
      env: override === undefined ? {} : { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: override } });
    try {
      const session = await sdk.openSession({ model: MODEL, disallowedTools: ["AskUserQuestion", "Agent", "Task"] });
      const options = runVendorSession.mock.calls.at(-1)?.[0].options;
      expect(options).toMatchObject({
        disallowedTools: ["AskUserQuestion", "Agent", "Task"],
        env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: override ?? "1" },
      });
      expect(options).not.toHaveProperty("hooks");
      session.close();
    } finally { await sdk.dispose(); }
  }
});

it("keeps a main-thread-only served MCP server away from subagents", async () => {
  const sdk = await createClaudeSdk({ home, models: [MODEL] });
  try {
    const session = await sdk.openSession({ model: MODEL, servedMcpServers: [{ name: "fleet-board", url: "http://127.0.0.1:1/mcp", mainThreadOnly: true }] });
    // 내장 종류를 끄고 남긴 유일한 정의에 그 서버가 없다. Fleet 소유 hook은 쓰지 않는다.
    const options = runVendorSession.mock.calls.at(-1)?.[0].options as unknown as { agents: Record<string, { disallowedTools: string[] }>; env: Record<string, string> };
    expect(options.env.CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS).toBe("1");
    expect(Object.values(options.agents).map((agent) => agent.disallowedTools)).toEqual([["mcp__fleet-board"]]);
    expect(options).not.toHaveProperty("hooks");
    session.close();
  } finally { await sdk.dispose(); }
});

describe("fail-closed refusals", () => {

  it("refuses a second concurrent turn on one instance", async () => {
    const sdk = await createClaudeSdk({ home, models: [MODEL] });
    const first = await sdk.startTurn({ prompt: "hi", model: MODEL });
    await expect(sdk.startTurn({ prompt: "hi", model: MODEL })).rejects.toThrow(/already running/);
    await drain(first);
    // 슬롯은 스트림 소진으로 돌아온다.
    await drain(await sdk.startTurn({ prompt: "hi", model: MODEL }));
    await sdk.dispose();
  });

  // V8 stops optimizing new regexps in a long-lived process, and unoptimized ones can exhaust the regexp stack on a large photo.
  it("accepts a large photo and refuses malformed base64 without optimized regexps", () => {
    const image = (data: string) => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
    v8.setFlagsFromString("--no-regexp-optimization");
    try {
      expect(() => assertClaudeInput(image("QUJD".repeat(2_000_000) + "QQ=="))).not.toThrow();
      for (const data of ["", "====", "A===", "QU=D", "QUJ!"]) expect(() => assertClaudeInput(image(data))).toThrow(TypeError);
    } finally {
      v8.setFlagsFromString("--regexp-optimization");
    }
  });

  it("keeps the session usable without ambient grants when the control fails and closes the live child if disposed mid-RPC", async () => {
    const closed = vi.fn();
    vendorClose = closed;
    let seenExcluded: ReadonlySet<string> | undefined;
    allowLoadedAmbientMcpImpl = async (excluded) => {
      seenExcluded = excluded;
      throw new TypeError("control API unavailable");
    };
    const sdk1 = await createClaudeSdk({ home, models: [MODEL], allowAmbientMcpServers: true });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const live = await sdk1.openSession({
        model: MODEL,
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
    const sdk2 = await createClaudeSdk({ home, models: [MODEL], allowAmbientMcpServers: true });
    try {
      const opening = expect(sdk2.openSession({ model: MODEL, permissionMode: "dontAsk" })).rejects.toThrow(/disposed/);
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
    const sdk = await createClaudeSdk({ home, models: [MODEL] });
    for (const key of ["agents", "hooks", "settingSources", "plugins", "extraArgs"]) {
      await expect(sdk.startTurn({ prompt: "hi", model: MODEL, [key]: {} } as never))
        .rejects.toThrow(new RegExp(key));
    }
    expect(runVendorQuery).not.toHaveBeenCalled();
    await sdk.dispose();
  });
});
