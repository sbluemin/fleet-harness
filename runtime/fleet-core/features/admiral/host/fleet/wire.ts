/**
 * 제독과 다른 머신의 사령관을 잇는 연결. 본체 코어 → 데스크톱 → 그 머신의 코어로 이어진 소켓 하나에 JSON을 한 줄씩 싣는다.
 *
 * 본체의 원장은 "다시 읽으라는 힌트가 오면 지금 상태를 읽는다"로 되어 있다. 그래서 머신은 사건을 하나씩 넘기지 않고, 본체가 부탁한
 * 읽기(`reads`)의 지금 값을 바뀔 때마다 보낸다. 끊겼다 이어지면 처음부터 전부 다시 보내므로 놓친 사건을 따로 메우지 않는다.
 * 본체가 `hello`에서 `patches`를 받을 수 있다고 하면, 한 번 보낸 읽기는 달라진 칸과 줄만 보낸다. 모르는 쪽과는 값 전체를 주고받는다.
 * 모양을 바꿀 때는 양쪽 버전이 다를 수 있다. 칸은 더하기만 하고, 깨지는 변경은 `FLEET_LINK_CAPABILITY`를 새로 만든다.
 */
import { StringDecoder } from "node:string_decoder";
import type { Duplex } from "node:stream";
import type { HomeRoomMessage, MachineRoomMessage } from "../../../commodore/host/taskforce/fleet-link.js";
import type { ConsoleHomeMessage, ConsoleMachineMessage } from "../../../console-use/host/link.js";
import type { DelegationRouteRow } from "./routes.js";
import type { AdmiralCommodoreRecord, AdmiralObjectiveDetail, AdmiralTaskforceRecord } from "../ports.js";

/** 방을 두고 오가는 말. 이 연결은 내용을 보지 않고 싣기만 한다(`commodore/host/taskforce/fleet-link.ts`). */
type RoomFrame<Message> = { readonly t: "rooms"; readonly m: Message };
/** 콘솔 화면을 쓰겠다는 말과 그 답. 이것도 싣기만 한다(`console-use/host/link.ts`). */
type ConsoleFrame<Message> = { readonly t: "console"; readonly m: Message };

/** 그 머신의 포트에서 부를 메서드와 인자. */
export type FleetCall = readonly [method: string, ...args: unknown[]];
export const readKey = (call: FleetCall): string => JSON.stringify(call);

export type HomeFrame =
  /** `at`은 본체의 시계. `patches`는 `ReadPatch`를, `rooms`와 `console`은 그 프레임을 받을 수 있다는 뜻이다. */
  | { readonly t: "hello"; readonly at: number; readonly patches?: true; readonly rooms?: true; readonly console?: true; readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] }
  /** 본체의 제독이 꺼져 있다. 콘솔 화면만 잇고, 머신은 상태를 보내지도 맡은 일의 주인을 바꾸지도 않는다. */
  | { readonly t: "hello"; readonly at: number; readonly console: true; readonly routes?: undefined }
  | { readonly t: "watch"; readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] }
  | { readonly t: "call"; readonly id: number; readonly call: FleetCall }
  | { readonly t: "cancel"; readonly id: number }
  | RoomFrame<HomeRoomMessage>
  | ConsoleFrame<ConsoleHomeMessage>
  | { readonly t: "ping" };

export interface MachineState {
  readonly commodores?: readonly AdmiralCommodoreRecord[];
  readonly taskforces?: readonly AdmiralTaskforceRecord[];
  readonly objectives?: { readonly set: readonly AdmiralObjectiveDetail[]; readonly gone: readonly string[] };
  readonly reads?: readonly (readonly [key: string, value: unknown])[];
  /** 이 연결에서 이미 보낸 읽기에서 달라진 것. */
  readonly patches?: readonly (readonly [key: string, patch: ReadPatch])[];
}

type ReadLine = { readonly seq: number };
/** 지난 줄도 바뀌거나 빠질 수 있어(별명, 비우기, 압축) 덧붙이지 않고 `seq`로 맞춘다. */
export interface ReadPatch {
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly dropped?: readonly string[];
  readonly lines?: readonly ReadLine[];
  readonly gone?: readonly number[];
}

/** 보낸 읽기. `parts`는 달라진 곳을 찾을 수 있게 나눈 것이고, 기록이 없는 값에는 없다. */
export interface SentRead {
  readonly whole: string;
  readonly parts?: { readonly fields: ReadonlyMap<string, string>; readonly lines: ReadonlyMap<number, string> };
}
export function sentRead(value: unknown, whole: string): SentRead {
  const { entries, ...rest } = (value ?? {}) as { readonly entries?: readonly ReadLine[] };
  // 받는 쪽은 `seq` 순서로 다시 세운다. 그 순서가 아니면 나누지 않는다.
  if (!Array.isArray(entries) || entries.some(({ seq }, index) => !Number.isFinite(seq) || (index > 0 && seq <= entries[index - 1]!.seq))) return { whole };
  return { whole, parts: {
    fields: new Map(Object.entries(rest).flatMap(([key, field]) => { const text = JSON.stringify(field); return text === undefined ? [] : [[key, text] as const]; })),
    lines: new Map(entries.map((line) => [line.seq, JSON.stringify(line)])),
  } };
}
/** 값 전체보다 작지 않으면 null. */
export function readPatch(before: SentRead | undefined, next: SentRead, value: unknown): ReadPatch | null {
  if (!before?.parts || !next.parts) return null;
  const changed = <K>(old: ReadonlyMap<K, string>, now: ReadonlyMap<K, string>) => [...now.keys()].filter((key) => old.get(key) !== now.get(key));
  const missing = <K>(old: ReadonlyMap<K, string>, now: ReadonlyMap<K, string>) => [...old.keys()].filter((key) => !now.has(key));
  const fields = changed(before.parts.fields, next.parts.fields);
  const dropped = missing(before.parts.fields, next.parts.fields);
  const seqs = new Set(changed(before.parts.lines, next.parts.lines));
  const gone = missing(before.parts.lines, next.parts.lines);
  const read = value as Readonly<Record<string, unknown>> & { readonly entries: readonly ReadLine[] };
  const patch: ReadPatch = {
    ...(fields.length ? { fields: Object.fromEntries(fields.map((key) => [key, read[key]])) } : {}), ...(dropped.length ? { dropped } : {}),
    ...(seqs.size ? { lines: read.entries.filter((line) => seqs.has(line.seq)) } : {}), ...(gone.length ? { gone } : {}),
  };
  return JSON.stringify(patch).length < next.whole.length ? patch : null;
}
/** 앞서 읽어 간 값을 건드리지 않게 새로 만든다. */
export function patchedRead(base: unknown, { fields, dropped = [], lines = [], gone = [] }: ReadPatch): unknown {
  const next = { ...base as { readonly entries: readonly ReadLine[] }, ...fields };
  for (const key of dropped) delete (next as Record<string, unknown>)[key];
  if (!lines.length && !gone.length) return next;
  const replaced = new Set([...gone, ...lines.map((line) => line.seq)]);
  return { ...next, entries: [...next.entries.filter((line) => !replaced.has(line.seq)), ...lines].sort((a, b) => a.seq - b.seq) };
}

export type MachineFrame =
  /** `at`은 그 머신의 시계. 첫 상태이고 전부를 담는다. */
  | { readonly t: "hello"; readonly at: number; readonly rooms?: true; readonly state: MachineState }
  | RoomFrame<MachineRoomMessage>
  | ConsoleFrame<ConsoleMachineMessage>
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
