import { StringDecoder } from "node:string_decoder";
import { RuntimeError, type RuntimeFailure } from "../canonical/index.js";
import type { AgyAcpProcess } from "./process.js";

export type Fields = Record<string, unknown>;
export const object = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
export const tokens = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
type RpcId = string | number;
const MAX_FRAME = 8 * 1024 * 1024;
const CONTROL_TIMEOUT = 10_000;
const disconnected = () => new RuntimeError("disconnected", "Antigravity ACP connection ended.");

export class AcpWire {
  private stopped = false;
  private nextId = 0;
  private remainder = "";
  private readonly pending = new Map<number, (error: RuntimeError | undefined, reply?: Fields) => void>();

  constructor(private readonly child: AgyAcpProcess,
    private readonly onMessage: (method: string, params: Fields, id?: RpcId) => void,
    private readonly onEnd: (failure: RuntimeFailure) => void) {
    const decoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.remainder += decoder.write(chunk);
        let i: number;
        while (!this.stopped && (i = this.remainder.indexOf("\n")) >= 0) {
          if (i > MAX_FRAME) throw disconnected();
          const line = this.remainder.slice(0, i);
          this.remainder = this.remainder.slice(i + 1);
          if (line.trim()) this.receive(object(JSON.parse(line)));
        }
        if (this.remainder.length > MAX_FRAME) throw disconnected();
      } catch { this.end(disconnected()); }
    });
    child.stdout.on("end", () => this.end(disconnected()));
    child.stdout.on("error", () => this.end(disconnected()));
    child.stdin.on("error", () => this.end(disconnected()));
    void child.exited.then(exit => this.end(exit.kind === "spawn-error"
      ? new RuntimeError("failed", exit.error.message) : disconnected()));
  }

  call(method: string, params: Fields, onReply?: (error: RuntimeError | undefined, result?: Fields) => void): Promise<Fields> {
    if (this.stopped) return Promise.reject(disconnected());
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      // Long-running prompts settle on reply, interrupt or disconnect, not the control-call deadline.
      const timer = method === "session/prompt" ? undefined : setTimeout(() => this.end(disconnected()), CONTROL_TIMEOUT);
      this.pending.set(id, (error, result) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(result ?? {});
        onReply?.(error, result);
      });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: Fields): void { this.write({ method, params }); }
  reply(id: RpcId, result: Fields): void { this.write({ id, result }); }
  unknown(id: RpcId): void { this.write({ id, error: { code: -32601, message: "Method not supported" } }); }

  end(error = disconnected()): void {
    if (this.stopped) return;
    this.stopped = true;
    this.remainder = "";
    // Dispose the session before rejecting the wire calls so close/interrupt owns settlement.
    this.onEnd(error);
    for (const reply of this.pending.values()) reply(error);
    this.pending.clear();
  }

  private write(payload: Fields): void {
    if (this.stopped) return;
    try { this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`); }
    catch { this.end(disconnected()); }
  }

  private receive(message: Fields): void {
    if (message.jsonrpc !== "2.0") throw disconnected();
    const id = typeof message.id === "number" || typeof message.id === "string" ? message.id : undefined;
    if (typeof message.method === "string") {
      this.onMessage(message.method, object(message.params), id);
      return;
    }
    if (typeof id !== "number") return;
    const reply = this.pending.get(id);
    this.pending.delete(id);
    if (!reply) return;
    const err = object(message.error);
    if ("error" in message) {
      // Provider error bodies can contain account names, coordinates or arbitrary stderr.
      const auth = err.code === -32000 && err.message === "Authentication required";
      reply(new RuntimeError(auth ? "authentication-required" : err.code === -32602 ? "invalid-request" : "failed",
        auth ? "Sign in through Antigravity before using ACP." : "Antigravity ACP rejected a request."));
    } else if ("result" in message) reply(undefined, object(message.result));
    else reply(disconnected());
  }
}
