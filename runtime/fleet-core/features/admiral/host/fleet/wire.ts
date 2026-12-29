/**
 * 제독과 다른 머신의 사령관을 잇는 연결. 본체 코어 → 데스크톱 → 그 머신의 코어로 이어진 소켓 하나에 JSON을 한 줄씩 싣는다.
 *
 * 본체의 원장은 "다시 읽으라는 힌트가 오면 지금 상태를 읽는다"로 되어 있다. 그래서 머신은 사건을 하나씩 넘기지 않고, 본체가 부탁한
 * 읽기(`reads`)의 지금 값을 바뀔 때마다 보낸다. 끊겼다 이어지면 처음부터 전부 다시 보내므로 놓친 사건을 따로 메우지 않는다.
 * 모양을 바꿀 때는 양쪽 버전이 다를 수 있다. 칸은 더하기만 하고, 깨지는 변경은 `FLEET_LINK_CAPABILITY`를 새로 만든다.
 */
import { StringDecoder } from "node:string_decoder";
import type { Duplex } from "node:stream";
import type { DelegationRouteRow } from "./routes.js";
import type { AdmiralCommodoreRecord, AdmiralObjectiveDetail, AdmiralTaskforceRecord } from "../ports.js";

/** 그 머신의 포트에서 부를 메서드와 인자. */
export type FleetCall = readonly [method: string, ...args: unknown[]];
export const readKey = (call: FleetCall): string => JSON.stringify(call);

export type HomeFrame =
  /** `at`은 본체의 시계. */
  | { readonly t: "hello"; readonly at: number; readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] }
  | { readonly t: "watch"; readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] }
  | { readonly t: "call"; readonly id: number; readonly call: FleetCall }
  | { readonly t: "cancel"; readonly id: number }
  | { readonly t: "ping" };

export interface MachineState {
  readonly commodores?: readonly AdmiralCommodoreRecord[];
  readonly taskforces?: readonly AdmiralTaskforceRecord[];
  readonly objectives?: { readonly set: readonly AdmiralObjectiveDetail[]; readonly gone: readonly string[] };
  readonly reads?: readonly (readonly [key: string, value: unknown])[];
}

export type MachineFrame =
  /** `at`은 그 머신의 시계. 첫 상태이고 전부를 담는다. */
  | { readonly t: "hello"; readonly at: number; readonly state: MachineState }
  | { readonly t: "state"; readonly state: MachineState }
  | { readonly t: "done"; readonly id: number; readonly value?: unknown }
  | { readonly t: "fail"; readonly id: number; readonly code: string }
  | { readonly t: "query"; readonly event: "start" | "reply" | "failed"; readonly input: { readonly commodoreId: string; readonly queryId: string; readonly text?: string; readonly code?: string; readonly tools?: readonly { readonly name: string; readonly ok: boolean }[] } }
  | { readonly t: "ping" };

/** 두 머신의 시계가 이보다 적게 다르면 같은 시계로 본다. */
const CLOCK_SLACK_MS = 2_000;
/** 초 단위로 맞춘다. 이을 때마다 몇 밀리초씩 달라지면 같은 기록이 달라 보인다. */
export const clockAhead = (difference: number): number => Math.abs(difference) < CLOCK_SLACK_MS ? 0 : Math.round(difference / 1000) * 1000;

const PING_MS = 10_000;
/** 큰 이미지를 보내는 동안에도 상대의 ping은 온다. 이만큼 아무것도 오지 않으면 끊긴 것이다. */
const SILENT_MS = 35_000;
/** 이미지 한도(전송 때 4/3배)보다 넉넉한 한 줄. */
const MAX_LINE = 96 * 1024 * 1024;

/** 한 줄에 JSON 하나. 어느 쪽이든 조용해지면 닫는다. */
export function createWire<Out, In>(socket: Duplex, handlers: { readonly frame: (frame: In) => void; readonly closed: () => void }) {
  const decoder = new StringDecoder("utf8");
  let parts: string[] = [];
  let length = 0;
  let heard = Date.now();
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    socket.destroy();
    handlers.closed();
  };
  const send = (frame: Out): void => { if (open) socket.write(`${JSON.stringify(frame)}\n`); };
  const timer = setInterval(() => {
    if (Date.now() - heard > SILENT_MS) close();
    else send({ t: "ping" } as Out);
  }, PING_MS);
  timer.unref?.();
  socket.on("data", (chunk: Buffer) => {
    heard = Date.now();
    const lines = decoder.write(chunk).split("\n");
    for (const [index, piece] of lines.entries()) {
      parts.push(piece);
      length += piece.length;
      if (length > MAX_LINE) return close();
      if (index === lines.length - 1) break;
      const line = parts.join("");
      parts = [];
      length = 0;
      if (!line) continue;
      try {
        const frame = JSON.parse(line) as In & { readonly t?: unknown };
        if (frame.t !== "ping") handlers.frame(frame);
      } catch { return close(); }
      if (!open) return;
    }
  });
  socket.on("error", () => { /* `close`가 뒤따른다. */ });
  socket.once("end", close);
  socket.once("close", close);
  if (socket.destroyed) queueMicrotask(close);
  return { send, close, isOpen: () => open };
}
