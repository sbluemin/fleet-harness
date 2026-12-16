import { RuntimeError } from "../canonical/index.js";
import type { StdioProcess } from "../stdio/process.js";
import { StdioRpc, text, type Fields, type RpcId } from "../stdio/wire.js";
export { object, array, text, count, type Fields, type RpcId } from "../stdio/wire.js";

/** Prompts settle on reply, cancel or disconnect. */
const UNBOUNDED = new Set(["session/prompt"]);
export const disconnected = (): RuntimeError => new RuntimeError("disconnected", "Antigravity ACP connection ended.");

export class AcpWire extends StdioRpc {
  constructor(child: StdioProcess, onMessage: (method: string, params: Fields, id?: RpcId) => void, onEnd: (error: RuntimeError) => void) {
    super(child, onMessage, onEnd, { disconnected, rpcError, unbounded: UNBOUNDED });
  }
}

/** Provider error bodies can carry account names or paths; only the code chooses the safe message. */
function rpcError(error: Fields): RuntimeError {
  const code = error.code;
  if (code === -32000 && /auth/i.test(text(error.message) ?? "")) {
    return new RuntimeError("authentication-required", "Sign in to Antigravity before using it from Fleet.");
  }
  if (code === -32602) return new RuntimeError("invalid-request", "Antigravity rejected a parameter of the request.");
  if (code === -32601) return new RuntimeError("unsupported", "The installed agy does not support this request.");
  return new RuntimeError("failed", "Antigravity ACP rejected a request.");
}
