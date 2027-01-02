import { commodoreAvatarKey, isWorldAdmiralHat, type AvatarBook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import { outfitHat, type RenderOutfit } from "../../character/props/prop-outfit.js";
import { resolveWorldActorAppearance, type WorldAdmiralHat } from "../../the-world/shared/world-actor-identity.js";
import type { CommodoreFeed, CommodoreFeeds } from "./companion-commodore-source.js";
import { commodoreWorkKinds, type CompanionWorkKind } from "./companion-work.js";

/** 얼굴로 서는 구성원의 수. `TaskforceFaces`가 그리는 만큼이다. */
const FACES = 4;

export interface CompanionRoomFace {
  readonly id: string;
  readonly base: number;
  readonly tone: IdentityTone;
  readonly hat: WorldAdmiralHat | null;
  readonly outfit?: RenderOutfit | undefined;
}

export interface CompanionRoomLook {
  readonly name: string;
  readonly faces: readonly CompanionRoomFace[];
}

/**
 * 바탕화면에 꺼낸 단체방의 이름과 구성원의 모습. 방은 함대의 대표에 있고 구성원은 어느 머신에나 산다.
 * 대표의 책에 없는 얼굴이 있을 때만 다른 머신의 책을 펴 본다. 모습을 모르는 채 그리면 다른 몽글이 잠깐 섰다가 바뀐다.
 */
export function createCompanionRoomSource({ feeds, connectionId, taskforceId, onChange, onWorkChanged, onGone }: {
  readonly feeds: CommodoreFeeds;
  readonly connectionId: string;
  readonly taskforceId: string;
  readonly onChange: (look: CompanionRoomLook) => void;
  readonly onWorkChanged?: ((kinds: readonly CompanionWorkKind[]) => void) | undefined;
  readonly onGone: () => void;
}) {
  const feed = feeds(connectionId);
  const leadId = feeds.leadOf(connectionId);
  const books: CommodoreFeed[] = [feed];
  const leaves: (() => void)[] = [];
  const world = leadId === connectionId ? feed : feeds(leadId);
  let searched = false;
  let disposed = false;
  let shown = "";
  let workKey = "";
  let currentMembers: readonly string[] = [];

  const bookOf = (id: string): AvatarBook | null => books.map((entry) => entry.book()).find((book) => book?.[commodoreAvatarKey(id)]) ?? null;
  const open = (entry: CommodoreFeed): void => {
    books.push(entry);
    leaves.push(entry.subscribe({ commodoreId: null, members: () => currentMembers, changed: emit }));
  };
  const search = async (): Promise<void> => {
    searched = true;
    const others = await feeds.othersOf(leadId);
    if (disposed) return;
    for (const id of others) if (id !== connectionId && id !== leadId) open(feeds(id));
    emit();
  };

  function emit(): void {
    const room = feed.room(taskforceId);
    if (disposed || !room || !feed.book()) return;
    currentMembers = room.members;
    const members = room.members.slice(0, FACES);
    if (!searched && (members.some((id) => !bookOf(id)) || room.members.some((id) => !books.some((entry) => entry.row(id))))) {
      void search();
      if (members.some((id) => !bookOf(id))) return;
    }
    const look: CompanionRoomLook = {
      name: room.name,
      faces: members.map((id) => {
        const gift = books.map((entry) => entry.row(id)).find((row) => row)?.world?.giftHat;
        const outfit = world.outfit(id);
        const hat = outfitHat(outfit, isWorldAdmiralHat(gift) ? gift : null);
        const { baseId, tone } = resolveWorldActorAppearance(bookOf(id), commodoreAvatarKey(id), hat);
        return { id, base: baseId, tone, hat, ...(outfit ? { outfit } : {}) };
      }),
    };
    const key = JSON.stringify(look);
    if (key !== shown) {
      shown = key;
      onChange(look);
    }
    const kinds = commodoreWorkKinds(books.flatMap((entry) => entry.roomObjectives(taskforceId)));
    const nextWorkKey = kinds.join();
    if (nextWorkKey !== workKey) {
      workKey = nextWorkKey;
      onWorkChanged?.(kinds);
    }
  }

  leaves.push(feed.subscribe({ commodoreId: null, roomId: taskforceId, members: () => currentMembers, changed: emit, gone: onGone }));
  if (world !== feed) open(world);
  emit();

  return {
    refreshAvatars(): void { for (const entry of books) entry.refreshAvatars(); },
    dispose(): void {
      disposed = true;
      for (const leave of leaves) leave();
    },
  };
}
