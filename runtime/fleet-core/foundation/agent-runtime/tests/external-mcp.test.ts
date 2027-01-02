import { describe, expect, it } from "vitest";
import { assertInternalMcpTokensNotShared } from "../src/mcp/served/external-catalog.js";

describe("assertInternalMcpTokensNotShared", () => {
  it("내부 MCP 토큰 재사용과 external 누수를 거부한다", () => {
    expect(() => assertInternalMcpTokensNotShared([], [
      { serverName: "fleet", token: "same-token" },
      { serverName: "wiki", token: "same-token" },
    ])).toThrow(/reused/);

    expect(() => assertInternalMcpTokensNotShared([
      {
        type: "http",
        name: "grep_app",
        url: "https://mcp.grep.app",
        headers: [{ name: "Authorization", value: "Bearer internal-token" }],
      },
    ], [
      { serverName: "host", token: "internal-token" },
    ])).toThrow(/leaked/);
  });
});
