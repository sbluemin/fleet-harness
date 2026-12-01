import { StringDecoder } from "node:string_decoder";

import { RuntimeError } from "../canonical/index.js";
import type { AgyProcess } from "./process.js";

export type Fields = Record<string, unknown>;
export type RpcId = string | number;
export const object = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
export const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const MAX_FRAME = 64 * 1024 * 1024;
const CONTROL_TIMEOUT_MS = 30_000;
/** Prompts and loads run as long as the provider needs; they settle on reply, cancel or disconnect. */
const UNBOUNDED = new Set(["session/prompt", "session/load"]);
export const disconnected = (): RuntimeError => new RuntimeError("disconnected", "Antigravity ACP connection ended.");

/** Newline-delimited JSON-RPC 2.0 over the agy child's stdio. */
export class AcpWire {
  private stopped = false;
  private nextId = 0;
  private buffer = "";
  private readonly pending = new Map<number, (error: RuntimeError | undefined, result?: Fields) => void>();

  constructor(
    private readonly child: AgyProcess,
    private readonly onMessage: (method: string, params: Fields, id?: RpcId) => void,
    private readonly onEnd: (error: RuntimeError) => void,
  ) {
    const decoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.buffer += decoder.write(chunk);
        let index: number;
        while (!this.stopped && (index = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, index);
          this.buffer = this.buffer.slice(index + 1);
          if (line.trim()) this.receive(object(JSON.parse(line)));
        }
        if (this.buffer.length > MAX_FRAME) throw disconnected();
      } catch { this.end(disconnected()); }
    });
    child.stdout.on("end", () => this.end(disconnected()));
    child.stdin.on("error", () => this.end(disconnected()));
    void child.exited.then((exit) => this.end(exit.kind === "spawn-error"
      ? new RuntimeError("failed", "The installed agy could not be started.") : disconnected()));
  }

  get ended(): boolean { return this.stopped; }

  /** `onReply` runs synchronously when the reply frame is read, before later frames are dispatched. */
  call(method: string, params: Fields, onReply?: (error: RuntimeError | undefined, result?: Fields) => void): Promise<Fields> {
    if (this.stopped) {
      const error = disconnected();
      onReply?.(error);
      return Promise.reject(error);
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = UNBOUNDED.has(method) ? undefined : setTimeout(() => this.end(disconnected()), CONTROL_TIMEOUT_MS);
      this.pending.set(id, (error, result) => {
        clearTimeout(timer);
        onReply?.(error, result);
        if (error) reject(error);
        else resolve(result ?? {});
      });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: Fields): void { this.write({ method, params }); }
  reply(id: RpcId, result: Fields): void { this.write({ id, result }); }
  unsupported(id: RpcId): void { this.write({ id, error: { code: -32601, message: "Method not found" } }); }

  end(error: RuntimeError = disconnected()): void {
    if (this.stopped) return;
    this.stopped = true;
    this.buffer = "";
    this.onEnd(error);
    const replies = [...this.pending.values()];
    this.pending.clear();
    for (const reply of replies) reply(error);
  }

  private write(payload: Fields): void {
    if (this.stopped) return;
    try { this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`); }
    catch { this.end(disconnected()); }
  }

  private receive(message: Fields): void {
    const id = typeof message.id === "number" || typeof message.id === "string" ? message.id : undefined;
    if (typeof message.method === "string") {
      this.onMessage(message.method, object(message.params), id);
      return;
    }
    if (typeof id !== "number") return;
    const reply = this.pending.get(id);
    if (!reply) return;
    this.pending.delete(id);
    if ("error" in message) reply(rpcError(object(message.error)));
    else reply(undefined, object(message.result));
  }
}

/** Provider error bodies can carry account names or paths; only the code chooses the safe message. */
function rpcError(error: Fields): RuntimeError {
  const code = error.code;
  if (code === -32000 && /auth/i.test(text(error.message) ?? "")) {
    return new RuntimeError("authentication-required", "Sign in to Antigravity before using it from Fleet.");
  }
  if (code === -32602) return new RuntimeError("invalid-request", "Antigravity rejected a parameter of the request.");
  if (code === -32002) return new RuntimeError("session-not-found", "Antigravity has no saved session with that id.");
  if (code === -32601) return new RuntimeError("unsupported", "The installed agy does not support this request.");
  return new RuntimeError("failed", "Antigravity ACP rejected a request.");
}
