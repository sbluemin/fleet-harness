import { StringDecoder } from "node:string_decoder";

import { RuntimeError } from "../canonical/index.js";
import type { StdioProcess } from "./process.js";

export type Fields = Record<string, unknown>;
export type RpcId = string | number;
export const object = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
export const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const MAX_FRAME = 64 * 1024 * 1024;
const CONTROL_TIMEOUT_MS = 30_000;
export interface RpcProtocol {
  disconnected(): RuntimeError;
  rpcError(error: Fields): RuntimeError;
  readonly unbounded?: ReadonlySet<string>;
}

/** Newline-delimited JSON-RPC 2.0 over a CLI child's stdio. */
export class StdioRpc {
  private stopped = false;
  private nextId = 0;
  private buffer = "";
  private readonly pending = new Map<number, (error: RuntimeError | undefined, result?: Fields) => void>();

  constructor(
    private readonly child: StdioProcess,
    private readonly onMessage: (method: string, params: Fields, id?: RpcId) => void,
    private readonly onEnd: (error: RuntimeError) => void,
    private readonly protocol: RpcProtocol,
  ) {
    const decoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.buffer += decoder.write(chunk);
        let index: number;
        while (!this.stopped && (index = this.buffer.indexOf("\n")) >= 0) {
          if (index > MAX_FRAME) throw this.protocol.disconnected();
          const line = this.buffer.slice(0, index);
          this.buffer = this.buffer.slice(index + 1);
          if (line.trim()) this.receive(object(JSON.parse(line)));
        }
        if (this.buffer.length > MAX_FRAME) throw this.protocol.disconnected();
      } catch { this.end(this.protocol.disconnected()); }
    });
    child.stdout.on("end", () => this.end(this.protocol.disconnected()));
    child.stdin.on("error", () => this.end(this.protocol.disconnected()));
    void child.exited.then((exit) => this.end(exit.kind === "spawn-error"
      ? new RuntimeError("failed", "The installed CLI could not be started.") : this.protocol.disconnected()));
  }

  get ended(): boolean { return this.stopped; }

  /** `onReply` runs synchronously when the reply frame is read, before later frames are dispatched. */
  call(method: string, params: Fields, onReply?: (error: RuntimeError | undefined, result?: Fields) => void): Promise<Fields> {
    if (this.stopped) {
      const error = this.protocol.disconnected();
      onReply?.(error);
      return Promise.reject(error);
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = this.protocol.unbounded?.has(method) ? undefined : setTimeout(() => this.end(this.protocol.disconnected()), CONTROL_TIMEOUT_MS);
      this.pending.set(id, (error, result) => {
        clearTimeout(timer);
        onReply?.(error, result);
        if (error) reject(error);
        else resolve(result ?? {});
      });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: Fields): void { this.write({ method, params }); }
  respond(id: RpcId, result: Fields): void { this.write({ id, result }); }
  unsupported(id: RpcId): void { this.write({ id, error: { code: -32601, message: "Method not found" } }); }

  end(error: RuntimeError = this.protocol.disconnected()): void {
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
    catch { this.end(this.protocol.disconnected()); }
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
    if ("error" in message) reply(this.protocol.rpcError(object(message.error)));
    else reply(undefined, object(message.result));
  }
}
