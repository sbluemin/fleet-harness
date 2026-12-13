import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import type { DesktopComputerRecordTarget, DesktopComputerUseCommand, DesktopComputerUseEvent, DesktopComputerUseHello, DesktopComputerUseMode, DesktopComputerUsePlatform, DesktopComputerUseRelayBody, DesktopRecordCommand, DesktopRecordReply } from "@fleet-console/protocol/desktop";
import type { ComputerUseHelperHost } from "../runtime/fleet-helper.js";
import type { ComputerUseHostState, HelperProcess } from "../runtime/platform.js";

/** 브라우저 채널이 붙은 뒤 이만큼 기다려도 컴퓨터 사용 hello가 없으면 옛 Desktop으로 본다. 그 전에는 연결 안 됨이다. */
export const COMPUTER_USE_OUTDATED_GRACE_MS = 5_000;

/** 열린 SSE 하나. 허브는 명령을 보내고, 채널을 바꿀 때 옛 스트림을 닫는다. */
export interface ComputerUseRelaySink {
  send(command: DesktopComputerUseCommand): void;
  close(): void;
}

export interface ComputerUseRelayHub extends ComputerUseHelperHost {
  /** 새 채널을 연다. 살아 있던 채널은 닫고 그 프로세스를 모두 끝낸다. 돌려준 함수는 스트림이 닫힐 때 부른다. */
  attach(channel: string, sink: ComputerUseRelaySink): () => void;
  /** Desktop의 relay POST. 살아 있는 채널이 아니면 false(409). */
  receive(body: DesktopComputerUseRelayBody): boolean;
  record(command: DesktopRecordCommand, target?: DesktopComputerRecordTarget, signal?: AbortSignal): Promise<DesktopRecordReply>;
  /** 연결이 바뀔 때(hello 도착, 끊김, 채널 교체). */
  onChange(listener: () => void): () => void;
  dispose(): void;
}

interface Channel {
  readonly id: string;
  readonly sink: ComputerUseRelaySink;
  readonly processes: Map<string, RelayedProcess>;
  readonly requests: Map<string, (result: DesktopRecordReply | Error) => void>;
  hello: DesktopComputerUseHello | null;
}

/**
 * Desktop이 띄운 헬퍼 하나를 `ChildProcess`처럼 보이게 한다. stdin 쓰기는 SSE 명령으로, Desktop이 relay로 보낸
 * stdout은 이 스트림으로 흘린다. `close`는 stdout을 다 내보낸 뒤에 한 번만 낸다 — 헬퍼 코드는 close 시점의 출력으로 답을 판정한다.
 */
class RelayedProcess extends EventEmitter implements HelperProcess {
  readonly stdout = new Readable({ read() {} });
  readonly stderr = new Readable({ read() {} });
  readonly stdin: Writable;
  private finished = false;

  constructor(readonly id: string, private readonly command: (command: DesktopComputerUseCommand) => boolean) {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        callback(this.command({ op: "stdin", process: id, data: chunk.toString("base64") }) ? null : new Error("computer_use_relay_closed"));
      },
      final: (callback) => {
        this.command({ op: "stdin-end", process: id });
        callback();
      },
    });
    // 끊긴 뒤의 쓰기 실패는 헬퍼 코드가 stdin 'error'로 받는다. 듣는 쪽이 없어도 프로세스를 무너뜨리지 않는다.
    this.stdin.on("error", () => undefined);
  }

  kill(): boolean {
    if (this.finished) return false;
    return this.command({ op: "kill", process: this.id });
  }

  output(data: string): void {
    if (!this.finished) this.stdout.push(Buffer.from(data, "base64"));
  }

  fail(error: Error): void {
    if (this.finished) return;
    this.emit("error", error);
    this.finish(null);
  }

  finish(code: number | null): void {
    if (this.finished) return;
    this.finished = true;
    this.stdin.destroy();
    this.stderr.push(null);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.emit("exit", code, null);
      this.emit("close", code, null);
    };
    if (this.stdout.readableFlowing === true) {
      this.stdout.once("end", close);
      this.stdout.once("close", close);
      this.stdout.once("error", close);
      this.stdout.push(null);
    } else {
      this.stdout.push(null);
      setImmediate(close);
    }
  }
}

export interface ComputerUseRelayHubOptions {
  /** 이 Console을 관리하는 Desktop이 있는가(락의 소유자가 Desktop). */
  readonly managed: boolean;
  /** hello가 오기 전 OS 판정에 쓰는 관리 Desktop의 예상 OS. */
  readonly expectedPlatform: DesktopComputerUsePlatform | null;
  /** 같은 Desktop의 브라우저 채널이 지금 붙어 있는가. 옛 Desktop 판정에만 쓴다. */
  readonly browserConnected?: () => boolean;
  readonly now?: () => number;
  readonly outdatedGraceMs?: number;
}

export function createComputerUseRelayHub(options: ComputerUseRelayHubOptions): ComputerUseRelayHub {
  const now = options.now ?? Date.now;
  const grace = options.outdatedGraceMs ?? COMPUTER_USE_OUTDATED_GRACE_MS;
  const listeners = new Set<() => void>();
  let channel: Channel | null = null;
  let lastHello: DesktopComputerUseHello | null = null;
  let browserSince: number | null = null;
  let sequence = 0;
  let disposed = false;

  const notify = () => {
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* 듣는 쪽의 실패가 중계를 막지 않는다. */ }
    }
  };
  const send = (target: Channel, command: DesktopComputerUseCommand): boolean => {
    if (channel !== target) return false;
    try { target.sink.send(command); return true; } catch { return false; }
  };
  const drop = (target: Channel) => {
    for (const process of target.processes.values()) process.finish(null);
    target.processes.clear();
    for (const finish of target.requests.values()) finish(new Error("record_disconnected"));
  };

  const host = (): ComputerUseHostState => {
    if (!options.managed) return { status: "unmanaged", platform: null, osRelease: null, hostLabel: null };
    const hello = channel?.hello ?? null;
    const known = hello ?? lastHello;
    const platform = known?.platform ?? options.expectedPlatform;
    const base = { platform, osRelease: known?.osRelease ?? null, hostLabel: known?.hostLabel ?? null };
    if (hello) return { status: "connected", ...base };
    // 옛 Desktop: 이 Console이 뜬 뒤 hello를 한 번도 받지 못했고, 브라우저 채널은 유예 시간보다 오래 붙어 있다.
    // 새 Desktop이 막 붙어 브라우저가 먼저 연결된 사이에는 연결 안 됨으로 둔다.
    const browser = options.browserConnected?.() === true;
    if (!browser) browserSince = null;
    else browserSince ??= now();
    const outdated = lastHello === null && browserSince !== null && now() - browserSince >= grace;
    return { status: outdated ? "desktop_outdated" : "manager_disconnected", ...base };
  };

  return {
    host,
    hello: () => channel?.hello ?? null,
    async record(command, target, signal) {
      const current = channel;
      if (!options.managed || !current?.hello?.recording) throw new Error("record_desktop_unavailable");
      if (signal?.aborted) throw new Error("record_cancelled");
      const request = `r${(++sequence).toString(36)}`;
      return new Promise<DesktopRecordReply>((resolve, reject) => {
        const finish = (result: DesktopRecordReply | Error) => {
          current.requests.delete(request);
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          if (result instanceof Error) reject(result);
          else resolve(result);
        };
        const cancel = () => finish(new Error("record_cancelled"));
        const timer = setTimeout(() => finish(new Error("record_timeout")), 20_000);
        timer.unref();
        signal?.addEventListener("abort", cancel, { once: true });
        current.requests.set(request, finish);
        if (!send(current, { op: "record", request, command, target })) finish(new Error("record_disconnected"));
      });
    },
    spawn(mode: DesktopComputerUseMode): HelperProcess {
      const target = channel;
      const id = `p${(++sequence).toString(36)}`;
      const process = new RelayedProcess(id, (command) => target !== null && send(target, command));
      if (!target?.hello || !send(target, { op: "spawn", process: id, mode })) {
        setImmediate(() => process.fail(new Error("computer_use_desktop_disconnected")));
        return process;
      }
      target.processes.set(id, process);
      process.once("close", () => { target.processes.delete(id); });
      return process;
    },
    attach(id, sink) {
      if (disposed) { sink.close(); return () => undefined; }
      const previous = channel;
      const next: Channel = { id, sink, processes: new Map(), requests: new Map(), hello: null };
      channel = next;
      if (previous) {
        drop(previous);
        try { previous.sink.close(); } catch { /* 이미 닫힌 스트림 */ }
      }
      send(next, { op: "ready", channel: id });
      notify();
      return () => {
        if (channel !== next) return;
        channel = null;
        drop(next);
        notify();
      };
    },
    receive(body) {
      const target = channel;
      if (!target || target.id !== body.channel) return false;
      if ("hello" in body) {
        target.hello = lastHello = body.hello;
        notify();
        return true;
      }
      // 한 채널의 POST는 Desktop이 직렬로 보내므로 배열 순서가 곧 헬퍼 출력 순서다.
      for (const event of body.events) dispatch(target, event);
      return true;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      disposed = true;
      const target = channel;
      channel = null;
      if (target) {
        drop(target);
        try { target.sink.close(); } catch { /* 이미 닫힌 스트림 */ }
      }
      listeners.clear();
    },
  };

  function dispatch(target: Channel, event: DesktopComputerUseEvent): void {
    if (event.op === "record") {
      target.requests.get(event.request)?.("reply" in event ? event.reply : new Error(event.error));
      return;
    }
    const process = target.processes.get(event.process);
    if (!process) return;
    switch (event.op) {
      case "spawned": return;
      case "stdout": process.output(event.data); return;
      case "exit": process.finish(event.code); return;
      case "error": process.fail(new Error(`computer_use_${event.reason}`)); return;
    }
  }
}
