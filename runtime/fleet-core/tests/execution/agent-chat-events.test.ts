import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  chatEventsFromSdkMessage,
  chatEventsFromTranscriptLine,
  summarizeToolInput,
  summarizeToolResult,
  tagChatOrigin,
} from "../../features/execution/host/agent/chat-events.js";
import { contextBreakdownOf } from "../../features/execution/host/agent/context-breakdown.js";
import { LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX } from "../../features/execution/host/agent/launch-attachments.js";

const CHAT_JOURNAL_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL("../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-journal-frames.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly pluginOriginAuthored: unknown;
  readonly pluginOriginWithAttachment: unknown;
  readonly maskedWriteToolDetail: unknown;
};

describe("chat transcript mapping", () => {
  it("maps a plain user line to a dispatch", () => {
    const events = chatEventsFromTranscriptLine(JSON.stringify({
      type: "user",
      timestamp: "2026-08-14T01:00:00.000Z",
      message: { role: "user", content: "tighten the refund path" },
    }));
    expect(events).toEqual([{ kind: "dispatch", text: "tighten the refund path", at: Date.parse("2026-08-14T01:00:00.000Z") }]);
  });

  it("restores a plugin origin only from the host's leading tag", () => {
    const prompt = "Commence the missions.\n\n> Keep the light theme readable.";
    const tagged = `<fleet-origin plugin="objectives" shown="24-56" format="markdown"/>\n${prompt}`;
    // 턴을 연 말과 도는 턴이 도중에 읽은 말 모두, 다시 열어도 라이브와 같은 출처·문면으로 선다 — 프롬프트는 숨는다.
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: { role: "user", content: tagged } })))
      .toEqual([{ kind: "dispatch", by: { kind: "plugin", pluginId: "objectives" }, text: "> Keep the light theme readable.", format: "markdown" }]);
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: tagged, commandMode: "prompt" } })))
      .toEqual([{ kind: "turn-inject", by: { kind: "plugin", pluginId: "objectives" }, text: "> Keep the light theme readable.", format: "markdown" }]);
    // 덧붙인 말의 행위·작성자도 다시 연 뒤 같은 발화자로 서도록 표식과 함께 돌아온다.
    const by = { kind: "plugin" as const, pluginId: "objectives", humanInput: { id: "10d824d9-7c30-4c0b-a15f-47f122e95b29", targetObjectiveId: "member", copy: true, act: "start" as const, author: "commodore" as const } };
    const authored = tagChatOrigin(prompt, by, prompt, "markdown");
    const restored = chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: { role: "user", content: authored } }));
    expect(restored).toEqual([{ kind: "dispatch", by, text: prompt, format: "markdown" }]);
    expect({ seq: 1, event: restored[0] }).toEqual(CHAT_JOURNAL_VECTORS.pluginOriginAuthored);
    const imitation = tagChatOrigin(authored, undefined, authored);
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: { role: "user", content: imitation } }))?.[0]).not.toHaveProperty("by");
    // 호스트가 무력화한 흉내와 사람 아닌 운반체의 태그는 출처가 되지 못한다.
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: { role: "user", content: `\u200B${tagged}` } })))
      .toEqual([{ kind: "dispatch", text: `\u200B${tagged}` }]);
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: tagged, commandMode: "prompt", origin: { kind: "peer" } } })))
      .toEqual([]);
  });

  it("keeps the attachment path out of the ledger and carries a preview coordinate instead", () => {
    const filePath = path.join(os.tmpdir(), "fleet-attachments-abc123", "attachment-xyz", "image.png");
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: `look at this\n\n${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}${filePath}` },
    });

    expect(chatEventsFromTranscriptLine(line, { resolveAttachmentId: () => "att-1" }))
      .toEqual([{ kind: "dispatch", text: "look at this", attachments: [{ id: "att-1" }] }]);
    // 스토어가 모르는 경로(지난 프로세스가 만든 것)도 경로를 되살리지 않는다 — 자리만 남는다.
    expect(chatEventsFromTranscriptLine(line))
      .toEqual([{ kind: "dispatch", text: "look at this", attachments: [{ lapsed: true }] }]);
    // 그룹 입력창의 플러그인 출처도 표시 문면과 첨부 좌표만 되찾는다 — 숨긴 프롬프트·경로는 나오지 않는다.
    const by = { kind: "plugin" as const, pluginId: "objectives", humanInput: { id: "10d824d9-7c30-4c0b-a15f-47f122e95b29" } };
    const tagged = tagChatOrigin(`private instruction\n\nlook at this\n\n${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}${filePath}`, by, "look at this");
    const restored = chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: { content: tagged } }), { resolveAttachmentId: () => "att-1" });
    expect(restored).toEqual([{ kind: "dispatch", by, text: "look at this", attachments: [{ id: "att-1" }] }]);
    expect({ seq: 1, event: restored[0] }).toEqual(CHAT_JOURNAL_VECTORS.pluginOriginWithAttachment);
    expect(chatEventsFromTranscriptLine(JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: tagged, commandMode: "prompt" } })))
      .toEqual([{ kind: "turn-inject", by, text: "look at this", attachments: [{ lapsed: true }] }]);
    // 사람이 같은 문장을 친 경우는 첨부가 아니다 — 보관소 경로일 때만 걷는다.
    expect(chatEventsFromTranscriptLine(JSON.stringify({
      type: "user",
      message: { role: "user", content: `${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}/tmp/notes/image.png` },
    }))).toEqual([{ kind: "dispatch", text: `${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}/tmp/notes/image.png` }]);
  });

  it("maps a tool_result carrier to the step's outcome", () => {
    expect(chatEventsFromTranscriptLine(JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "2 tests, OK\ntrailing noise" }],
      },
    }))).toEqual([{ kind: "tool-result", id: "t1", ok: true, summary: "2 tests, OK", toolDetail: { sections: [{ kind: "result", text: "2 tests, OK\ntrailing noise" }] } }]);

    expect(chatEventsFromTranscriptLine(JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "exit 2: no such file" }] }],
      },
    }))).toEqual([{ kind: "tool-result", id: "t2", ok: false, summary: "exit 2: no such file", toolDetail: { sections: [{ kind: "result", text: "exit 2: no such file" }] } }]);
    const wrapped = chatEventsFromTranscriptLine(JSON.stringify({ type: "user", message: {
      content: [{ type: "tool_result", tool_use_id: "t3", is_error: true, content: "<tool_use_error>Permission denied</tool_use_error>" }],
    } }));
    expect(wrapped).toEqual([{ kind: "tool-result", id: "t3", ok: false, summary: "Permission denied", toolDetail: {
      sections: [{ kind: "result", text: "<tool_use_error>Permission denied</tool_use_error>" }],
    } }]);
  });

  it.each([
    [{ type: "user", isMeta: true, message: { role: "user", content: "meta" } }],
    [{ type: "user", isSidechain: true, message: { role: "user", content: "sidechain" } }],
    // 속성 없는 리마인더는 실측 25/25가 isMeta를 달고 오므로 입구에서 걸린다.
    [{ type: "user", isMeta: true, message: { role: "user", content: "<system-reminder>noise</system-reminder>" } }],
    [{ type: "mode", mode: "normal" }],
    [{ type: "file-history-snapshot" }],
  ])("stays silent for non-conversation line %#", (line) => {
    expect(chatEventsFromTranscriptLine(JSON.stringify(line))).toEqual([]);
  });

  it("bounds and masks tool detail through live, transcript replay and browser DTOs", () => {
    const cwd = path.join(os.tmpdir(), "fleet-chat-detail");
    const source = `${cwd}/src/example.ts`;
    const input = { file_path: source, content: `const token = "sk-abcdefghijklmnopqrstuvwxyz";\nconst api_key = "private-value";\nconst password = "correct horse battery staple";\nconst private_key = \`-----BEGIN PRIVATE KEY-----\nSYNTHETIC-PEM-BODY-XYZ\n-----END PRIVATE KEY-----\`;\n${"line\n".repeat(240)}` };
    const assistant = { type: "assistant", message: { content: [{ type: "tool_use", id: "call-1", name: "Write", input }] } };
    const opts = { cwd, toolNames: new Map([["call-1", "Write"]]) };
    const live = chatEventsFromSdkMessage(assistant, opts);
    const replayed = chatEventsFromTranscriptLine(JSON.stringify(assistant), opts);
    expect(live).toEqual(replayed);
    expect({ seq: 1, event: live[0] }).toEqual(CHAT_JOURNAL_VECTORS.maskedWriteToolDetail);
    expect(live[0]?.kind).toBe("tool");
    const detail = live[0]?.kind === "tool" ? live[0].toolDetail : undefined;
    expect(detail?.sections[0]?.kind).toBe("write");
    expect(detail?.sections[0]?.truncated).toBe(true);
    expect(JSON.stringify(detail)).toContain("[가림]");
    expect(JSON.stringify(detail)).not.toContain("private-value");
    expect(JSON.stringify(detail)).not.toContain("horse battery staple");
    expect(JSON.stringify(detail)).not.toContain("SYNTHETIC-PEM-BODY-XYZ");
    expect(JSON.stringify(detail)).not.toContain(cwd);
    const result = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: "Wrote the file." }] } };
    expect(chatEventsFromSdkMessage(result, opts)).toEqual(chatEventsFromTranscriptLine(JSON.stringify(result), opts));
    expect(live[0]).toMatchObject({ change: { added: 0, removed: 0, written: 246 } });
    const read = chatEventsFromSdkMessage({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "read-1", content: "  100→export const item = 1;\n  101\t</div>\n102→-----BEGIN RSA PRIVATE KEY-----\n103→SYNTHETIC-PEM-BODY-XYZ\n104→-----END RSA PRIVATE KEY-----\n105→const trailer = true;" }] } }, {
      cwd, toolNames: new Map([["read-1", "Read"]]),
    })[0];
    expect(read).toMatchObject({ kind: "tool-result", toolDetail: { sections: [{ kind: "read", firstLine: 100, text: "export const item = 1;\n</div>\n[가림]\n\n\nconst trailer = true;" }] } });
    const edited = chatEventsFromSdkMessage({ type: "assistant", message: { content: [{ type: "tool_use", id: "edit-1", name: "Edit", input: {
      file_path: source, old_string: "const path = '/api/v1/x';", new_string: "  /** Optional note */\n  </div>\n  const path = '/api/v1/x';\n  const file = '/var/private-owner/secret.txt';",
    } }] } }, { cwd })[0];
    expect(edited).toMatchObject({ kind: "tool", toolDetail: { sections: [
      { kind: "before", text: "const path = '/api/v1/x';" },
      { kind: "after", text: "  /** Optional note */\n  </div>\n  const path = '/api/v1/x';\n  const file = '…/private-owner/secret.txt';", masked: true },
    ] } });
    const code = "readonly token: string;\npassword?: string;\nexport const config = { auth: true, apiKey: process.env.API_KEY };\nconst fromEnv = { token: env.FLEET_TOKEN };";
    const maskedCode = chatEventsFromSdkMessage({ type: "assistant", message: { content: [{ type: "tool_use", id: "write-2", name: "Write", input: {
      file_path: source, content: `${code}\nconst password = \"hunter2secretvalue\";\n\"api_key\": \"abc123secretvalue\"`,
    } }] } }, { cwd })[0];
    const displayed = maskedCode?.kind === "tool" ? maskedCode.toolDetail?.sections[0]?.text ?? "" : "";
    expect(displayed).toContain(code);
    expect(displayed).not.toContain("hunter2secretvalue");
    expect(displayed).not.toContain("abc123secretvalue");
    const yamlRead = chatEventsFromSdkMessage({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "read-yaml", content: "120→password: correct horse battery staple\n121→token: |\n122→  synthetic first\n123→  synthetic second\n124→public: kept\n125→credentials: {password: correct horse battery staple, public: kept}" }] } }, {
      cwd, toolNames: new Map([["read-yaml", "Read"]]),
    })[0];
    expect(yamlRead).toMatchObject({ kind: "tool-result", toolDetail: { sections: [{ kind: "read", firstLine: 120,
      text: "password: [가림]\ntoken: [가림]\n  [가림]\n  [가림]\npublic: kept\ncredentials: {password: [가림], public: kept}", masked: true,
    }] } });
    const longOutput = `${"older\n".repeat(70)}FLEET_TOKEN=private-value\n${"newer\n".repeat(20)}`;
    const shellResult = chatEventsFromSdkMessage({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "shell-1", content: longOutput }] } }, {
      cwd, toolNames: new Map([["shell-1", "Bash"]]),
    })[0];
    expect(shellResult?.kind).toBe("tool-result");
    const output = shellResult?.kind === "tool-result" ? shellResult.toolDetail?.sections[0] : undefined;
    expect(output?.truncated).toBe(true);
    expect(output?.text.split("\n").length).toBeLessThanOrEqual(60);
    expect(output?.text).not.toContain("private-value");
  });

  it("maps assistant text and tool_use, and never leaks thinking", () => {
    const events = chatEventsFromTranscriptLine(JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "secret reasoning" },
          { type: "text", text: "done." },
          { type: "tool_use", name: "Read", input: { file_path: "src/billing/refund.ts" } },
        ],
      },
    }));
    expect(events).toEqual([
      { kind: "text", text: "done." },
      { kind: "tool", name: "Read", detail: "src/billing/refund.ts" },
    ]);
    expect(JSON.stringify(events)).not.toContain("secret reasoning");
  });
});

describe("summarizeToolResult", () => {

  it("masks obvious credential shapes", () => {
    expect(summarizeToolResult("token=sk-abcdefghijklmnopqrstuvwxyz")).toBe("token=sk-…");
    expect(summarizeToolResult("ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe("ghp_…");
    // 헤더 이름은 남고 토큰만 사라진다 — 무엇이 실렸는지는 읽히되 값은 나가지 않는다.
    expect(summarizeToolResult("Authorization: Bearer abcdefghijklmnopqrstuvwxyz")).toBe("Authorization: Bearer …");
    expect(summarizeToolInput({ command: "API_KEY=sk-abcdefghijklmnopqrstuvwxyz run" })).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });
});

describe("chat SDK job mapping", () => {
  it("does not treat a workflow_progress model pin as the actual model", () => {
    expect(chatEventsFromSdkMessage({
      type: "system",
      subtype: "task_progress",
      task_id: "wf-1",
      description: "running",
      usage: { total_tokens: 12, tool_uses: 1, duration_ms: 40 },
      workflow_progress: [{
        type: "workflow_agent",
        label: "composer-run",
        phaseTitle: "Measure",
        model: "claude-gateway--xai--grok-4",
        agentId: "a1b2c3d4e5f6a7b8",
        state: "done",
      }],
    })).toEqual([{
      kind: "job-progress",
      id: "wf-1",
      note: "running",
      tokens: 12,
      tools: 1,
      durationMs: 40,
      stages: [{ title: "Measure", agents: [{ label: "composer-run", state: "done" }] }],
    }]);
  });
});

describe("contextBreakdownOf provenance", () => {
  it("classifies MCP and skill origins by Fleet, plugin, home, and theater without leaking filesystem paths", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ctx-prov-"));
    try {
      const theaterA = path.join(tmp, "team-a", "app");
      const theaterB = path.join(tmp, "team-b", "app");
      const theaterSingle = path.join(tmp, "fleet-harness");
      const worktreeDir = path.join(tmp, "external-wt");
      const fleetPluginDir = path.join(tmp, "fleet-plugins", "agent-browser");
      const homeDir = path.join(tmp, "claude-home");
      fs.mkdirSync(path.join(theaterA, ".claude", "skills", "deploy"), { recursive: true });
      fs.mkdirSync(path.join(theaterB, ".claude", "skills", "migrate"), { recursive: true });
      fs.mkdirSync(path.join(theaterSingle, ".git", "worktrees", "wt1"), { recursive: true });
      fs.mkdirSync(path.join(worktreeDir, ".claude", "skills", "pr-check"), { recursive: true });
      fs.writeFileSync(path.join(worktreeDir, ".git"), `gitdir: ${path.join(theaterSingle, ".git", "worktrees", "wt1")}\n`);
      fs.writeFileSync(path.join(theaterA, ".mcp.json"), JSON.stringify({ mcpServers: { storybook: { command: "npx", args: ["storybook"] }, database: { command: "npx", args: ["db-a"] } } }));
      fs.writeFileSync(path.join(theaterB, ".mcp.json"), JSON.stringify({ mcpServers: { database: { command: "npx", args: ["db-b"] } } }));
      fs.mkdirSync(path.join(fleetPluginDir, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(fleetPluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "agent-browser" }));
      fs.mkdirSync(path.join(homeDir, "plugins", "super-review"), { recursive: true });

      const breakdown = contextBreakdownOf(
        {
          usedTokens: 50_000,
          windowTokens: 500_000,
          breakdown: [{ label: "MCP tools", tokens: 45_000 }, { label: "Skills", tokens: 5_000 }],
          mcpTools: [
            { name: "mcp__fleet-commander__objective_read", server: "fleet-commander", tokens: 800 },
            { name: "mcp__plugin_pdfm-mcp_pdfm-mcp__list_vms", server: "plugin_pdfm-mcp_pdfm-mcp", tokens: 1200 },
            { name: "mcp__plugin_cloudflare_workers__docs", server: "plugin_cloudflare_workers", tokens: 600 },
            { name: "mcp__claude_ai_Claude_Docs__search", server: "claude_ai_Claude_Docs", tokens: 400 },
            { name: "mcp__linear__list_issues", server: "linear", tokens: 300 },
            { name: "mcp__storybook__list", server: "storybook", tokens: 200 },
          ],
          skills: [
            { name: "agent-browser", source: "plugin", plugin: "agent-browser", path: path.join(fleetPluginDir, "skills", "agent-browser", "SKILL.md"), tokens: 320 },
            { name: "morning", source: "plugin", plugin: "home-skills", tokens: 150 },
            { name: "docs", source: "syncedSkills", tokens: 340 },
            { name: "pr-audit", source: "plugin", plugin: "super-review", path: path.join(homeDir, "plugins", "super-review", "SKILL.md"), tokens: 180 },
            { name: "deploy", source: "projectSettings", path: path.join(theaterA, ".claude", "skills", "deploy", "SKILL.md"), tokens: 220 },
            { name: "migrate", source: "projectSettings", path: path.join(theaterB, ".claude", "skills", "migrate", "SKILL.md"), tokens: 210 },
            { name: "pr-check", source: "projectSettings", path: path.join(worktreeDir, ".claude", "skills", "pr-check", "SKILL.md"), tokens: 190 },
          ],
        },
        undefined,
        {
          fleetMcpServers: ["fleet-commander"],
          fleetPluginDirs: [fleetPluginDir],
          fleetPlugins: ["pdfm-mcp", "cloudflare"],
          fleetPluginMcpServers: [
            { plugin: "pdfm-mcp", server: "pdfm-mcp", name: "plugin:pdfm-mcp:pdfm-mcp" },
            { plugin: "cloudflare", server: "workers", name: "plugin:cloudflare:workers" },
          ],
          homeMcpServers: ["linear"],
          homePlugins: ["super-review"],
          homeSkillsPlugin: "home-skills",
          claudeHomeDir: homeDir,
          theaterDirs: [theaterA, theaterB, theaterSingle],
          cwd: worktreeDir,
          readsUserClaudeHome: true,
        },
      );

      expect(breakdown.mcpTools.map((row) => ({ origin: row.origin, originKind: row.originKind, groupLabel: row.groupLabel }))).toEqual([
        { origin: "fleet", originKind: undefined, groupLabel: "fleet-commander" },
        { origin: "fleet_plugin", originKind: "plugin", groupLabel: "pdfm-mcp" },
        { origin: "fleet_plugin", originKind: "plugin", groupLabel: "cloudflare · workers" },
        { origin: "home", originKind: "account", groupLabel: "Claude Docs" },
        { origin: "home", originKind: "user", groupLabel: "linear" },
        { origin: "project", originKind: undefined, groupLabel: "team-a/app · storybook" },
      ]);

      expect(breakdown.skills.map((row) => ({ name: row.name, origin: row.origin, originKind: row.originKind, groupLabel: row.groupLabel, plugin: row.plugin }))).toEqual([
        { name: "agent-browser", origin: "fleet_plugin", originKind: "plugin", groupLabel: "agent-browser", plugin: "agent-browser" },
        { name: "morning", origin: "home", originKind: "user", groupLabel: undefined, plugin: undefined },
        { name: "docs", origin: "home", originKind: "account", groupLabel: undefined, plugin: undefined },
        { name: "pr-audit", origin: "home", originKind: "plugin", groupLabel: "super-review", plugin: "super-review" },
        { name: "deploy", origin: "project", originKind: undefined, groupLabel: "team-a/app", plugin: undefined },
        { name: "migrate", origin: "project", originKind: undefined, groupLabel: "team-b/app", plugin: undefined },
        { name: "pr-check", origin: "project", originKind: undefined, groupLabel: "fleet-harness", plugin: undefined },
      ]);

      const serialized = JSON.stringify({ mcpTools: breakdown.mcpTools, skills: breakdown.skills });
      expect(serialized).not.toContain(tmp);
      expect(serialized).not.toContain("home-skills");

      // 둘 이상의 작전 구역이 같은 MCP 서버 이름(`database`)을 선언할 때:
      // 활성 세션의 작전 구역(`theaterB`)이 우선하고, 활성 프로젝트에 없는 모호한 충돌은 임의의 작전 구역을 붙이지 않는다.
      const activeBeta = contextBreakdownOf(
        {
          usedTokens: 1_000,
          windowTokens: 500_000,
          breakdown: [{ label: "MCP tools", tokens: 1_000 }],
          mcpTools: [{ name: "mcp__database__query", server: "database", tokens: 500 }],
        },
        undefined,
        { theaterDirs: [theaterA, theaterB], cwd: theaterB, readsUserClaudeHome: true },
      );
      expect(activeBeta.mcpTools[0]).toMatchObject({ origin: "project", groupLabel: "team-b/app · database" });

      const ambiguousOther = contextBreakdownOf(
        {
          usedTokens: 1_000,
          windowTokens: 500_000,
          breakdown: [{ label: "MCP tools", tokens: 1_000 }],
          mcpTools: [{ name: "mcp__database__query", server: "database", tokens: 500 }],
        },
        undefined,
        { theaterDirs: [theaterA, theaterB], cwd: path.join(tmp, "objectives"), ignoreCwdAsProject: true, readsUserClaudeHome: true },
      );
      expect(ambiguousOther.mcpTools[0]).toMatchObject({ origin: "project", groupLabel: "database" });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
