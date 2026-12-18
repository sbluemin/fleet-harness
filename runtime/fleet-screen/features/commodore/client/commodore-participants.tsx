import type { ConversationSpeaker, ConversationParticipant } from "../../execution/shared/conversation/types.js";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";

/** 전언의 양쪽을 명부에 싣는다. 이름이 바뀌어도 사령관 UUID가 같은 참여자다. */
export function commodoreParticipants(speaker: ConversationSpeaker, turning: boolean, entries: readonly AgentConversationEntry[]): readonly ConversationParticipant[] {
  const peers = new Map<string, ConversationSpeaker>();
  for (const entry of entries) if (entry.kind === "delegation") {
    for (const peer of [entry.sender, ...entry.recipients]) if (peer.commodoreId && peer.commodoreId !== speaker.commodoreId) peers.set(peer.commodoreId, peer);
  }
  return [{ speaker, activity: turning ? "running" : "idle" }, ...[...peers.values()].map((peer) => ({ speaker: peer, activity: "unknown" as const }))];
}
