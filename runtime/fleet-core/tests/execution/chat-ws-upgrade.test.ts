import { describe, expect, it, vi } from "vitest";

import { createChatUpgradeHandler, type ChatTicketContext } from "../../features/execution/host/agent/chat-transport.js";

function context(overrides: Partial<ChatTicketContext> = {}): ChatTicketContext {
  return { cwd: "/tmp", sessionId: "op-1", ...overrides };
}

describe("agent chat ws upgrade", () => {
  it("destroys a chat upgrade when no chat attach is bound", () => {
    const handler = createChatUpgradeHandler({
      tickets: { consume: () => context() },
      isAuthorized: () => true,
    });
    const socket = { destroy: vi.fn() };
    const handled = handler.handleUpgrade({
      req: { url: "/api/v1/agent/ws?ticket=chat" } as never,
      socket: socket as never,
      head: Buffer.alloc(0),
      pathname: "/api/v1/agent/ws",
    });
    expect(handled).toBe(true);
    expect(socket.destroy).toHaveBeenCalled();
  });

  it("destroys an unauthorized upgrade before consuming the ticket", () => {
    const consume = vi.fn(() => context());
    const handler = createChatUpgradeHandler({
      tickets: { consume },
      isAuthorized: () => false,
      attachChat: vi.fn(),
    });
    const socket = { destroy: vi.fn() };
    handler.handleUpgrade({
      req: { url: "/api/v1/agent/ws?ticket=chat" } as never,
      socket: socket as never,
      head: Buffer.alloc(0),
      pathname: "/api/v1/agent/ws",
    });
    expect(consume).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalled();
  });
});
