/**
 * 함대 콘솔과 머신이 방을 두고 주고받는 말. 제독이 쓰는 연결(`admiral/host/fleet/wire.ts`)에 `rooms` 프레임으로 실린다.
 *
 * 방의 주인은 함대 콘솔 하나다. 머신은 자기 사령관이 든 방의 사본을 메모리에 두고, 말·읽은 자리·보드 쓰기 묶음을 부탁한다.
 * 부탁(`op`)마다 번호가 있어 답을 받지 못해 다시 보내도 한 번만 적힌다. 양쪽 `hello`가 방을 안다고 할 때만 쓴다.
 * 두 쪽의 버전이 다를 수 있으므로 칸은 더하기만 한다.
 */
import type { TaskforceAction, TaskforceLedgerEntry, TaskforceState } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";

/** 한 성원의 판단. 결과가 났으면 `outcome`만 있다. */
export interface RoomJudging {
  readonly seq?: number;
  readonly reviewing?: boolean;
  readonly blocksPeers?: boolean;
  readonly outcome?: { readonly outcome: "spoke" | "silent" | "failed"; readonly at: number };
}
export type RoomJudgings = Readonly<Record<string, RoomJudging>>;

export interface RoomPost {
  readonly text: string;
  readonly mentions: readonly string[];
  readonly replyTo?: number;
  readonly respondingTo?: number;
}
export type RoomOp = { readonly id: string; readonly taskforceId: string; readonly commodoreId: string } & (
  | { readonly kind: "post"; readonly post: RoomPost }
  /** `after`는 아직 번호를 받지 못한 말의 부탁 번호다. */
  | { readonly kind: "actions"; readonly actions: readonly TaskforceAction[]; readonly replyTo?: number; readonly after?: string }
  | { readonly kind: "read"; readonly through: number }
);
/** 삭제된 사령관. 든 방 모두에서 뺀다. */
export interface RoomLeave { readonly id: string; readonly kind: "leave"; readonly commodoreId: string; }

export interface RoomImage { readonly seq: number; readonly id: string; readonly mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; readonly data: string; }
export interface MoveFile { readonly path: string; readonly size: number; }

export type HomeRoomMessage =
  | { readonly k: "room"; readonly state: TaskforceState; readonly names: Readonly<Record<string, string>>; readonly entries: readonly TaskforceLedgerEntry[]; readonly judging: RoomJudgings; readonly images?: readonly RoomImage[]; readonly from: number; readonly more?: true }
  /** 이 머신이 봐야 할 방의 전부. 없는 방은 놓는다. */
  | { readonly k: "rooms"; readonly ids: readonly string[] }
  | { readonly k: "done"; readonly id: string; readonly seq?: number }
  | { readonly k: "refused"; readonly id: string; readonly code: string }
  | { readonly k: "image"; readonly req: number; readonly image: RoomImage | null }
  | { readonly k: "move"; readonly req: number; readonly taskforceId: string; readonly act: "open" }
  | { readonly k: "move"; readonly req: number; readonly taskforceId: string; readonly act: "file"; readonly path: string; readonly offset: number }
  | { readonly k: "move"; readonly req: number; readonly taskforceId: string; readonly act: "seal"; readonly size: number; readonly sha: string; readonly files: number }
  | { readonly k: "move"; readonly req: number; readonly taskforceId: string; readonly act: "done" };

export type MachineRoomMessage =
  | { readonly k: "hello"; readonly have: Readonly<Record<string, number>>; readonly moving: readonly string[]; readonly sealed: readonly string[] }
  | { readonly k: "moving"; readonly ids: readonly string[] }
  | { readonly k: "op"; readonly op: RoomOp | RoomLeave }
  /** `known`은 이 판단이 본 마지막 줄. 그 뒤에 온 지목은 아직 모른다. */
  | { readonly k: "judging"; readonly taskforceId: string; readonly known: number; readonly judging: RoomJudgings }
  | { readonly k: "image"; readonly req: number; readonly taskforceId: string; readonly seq: number; readonly imageId: string }
  | { readonly k: "moved"; readonly req: number; readonly result: MoveAnswer };

export type MoveAnswer =
  | { readonly size: number; readonly files: readonly MoveFile[] }
  | { readonly data: string }
  | { readonly state: TaskforceState }
  /** 답하는 사령관이 있다. */
  | { readonly busy: true }
  /** 그사이 말이 더 쌓였다. */
  | { readonly changed: true }
  | { readonly gone: true }
  | { readonly ok: true };

export interface RoomChannel<In> {
  receive(message: In): void;
  close(): void;
}

/** 옮길 방 폴더에서 원장이 아닌 것은 그림뿐이다. */
export const MOVE_IMAGE = /^images\/\d{1,15}\/[A-Za-z0-9_-]{1,128}\.(?:png|jpg|gif|webp)$/u;
export const MOVE_LEDGER = "ledger.jsonl";
export const MOVE_CHUNK = 2 * 1024 * 1024;
