import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { CommodoreAsk, CommodoreLiveEvent, CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
export interface CommodoreClientSnapshot {
  readonly commodoreId: string | null;
  readonly active: boolean;
  readonly stalled: readonly string[];
  readonly enabled: boolean;
  readonly peek: boolean;
  readonly view: CommodoreStateView | null;
  readonly asks: readonly CommodoreAsk[];
  readonly live?: readonly CommodoreLiveEvent[];
}

/** `server`를 생략하면 화면의 서버다. 주면 그 머신의 사령관을 읽고 그 머신으로 보낸다. */
export interface CommodoreClientHost {
  read(commodoreId: string, server?: ServerStore | null): CommodoreClientSnapshot;
  subscribe(listener: () => void, server?: ServerStore): () => void;
  revision(): number;
  /** Theater 등록 수와 독립된 사령관 UUID 목록. */
  ids(server?: ServerStore | null): readonly string[];
  /** 진행 중인 사령관 목록 갱신이 끝날 때까지 기다려 최신 목록 성공 여부를 돌려준다. */
  waitForListRefresh?(server?: ServerStore | null): Promise<boolean>;
  load(commodoreId: string, server?: ServerStore | null): Promise<void>;
  open(commodoreId: string, options?: { readonly tab?: "log" | "info" | "memory" | "settings" | "goals"; readonly ask?: string; readonly revealAt?: number; readonly readOnly?: boolean; readonly objectiveId?: string; readonly mobile?: boolean }): boolean;
  language(): "en" | "ko" | undefined;
  conversationActive(): boolean;
  subscribeConversation(listener: () => void): () => void;
}
