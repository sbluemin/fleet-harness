import { EMPTY_REFERENCE_VALUE, type CommodoreReferenceValue } from "../../commodore/client/commodore-reference-input.js";
import type { ComposerAttachmentTransfer } from "../../execution/client/composer-primitives/attachment-store.js";
import { readAdmiralDraft } from "./admiral-state.js";

/**
 * 입안 무대가 없는 창(데스크톱 컴패니언)의 초안을 콘솔 본 창으로 옮긴다.
 *
 * 내놓은 쪽은 받는 쪽이 "받았다"고 답할 때까지 초안을 그대로 둔다. 본 창이 열리지 않거나 다른 서버에 머물면
 * 아무것도 사라지지 않는다. 글·참조·그림은 두 창 사이에서만 오가고, 본 창을 여는 신호에는 번호만 싣는다.
 */

interface DraftMessage {
  readonly value: CommodoreReferenceValue;
  readonly attachments: readonly ComposerAttachmentTransfer[];
}
interface TakenMessage {
  readonly taken: readonly string[];
}

const TAKE_TIMEOUT_MS = 10_000;

const openChannel = (connectionId: string, id: string): BroadcastChannel | null =>
  typeof BroadcastChannel === "function" ? new BroadcastChannel(JSON.stringify(["fleet.admiral-planning.v1", connectionId, id])) : null;

let offered: { readonly draft: ReturnType<typeof readAdmiralDraft>; readonly id: string; readonly channel: BroadcastChannel | null } | null = null;

/** 지금 초안을 내놓고, 받아 갈 번호를 돌려준다. 아직 받아 가지 않은 초안이면 같은 번호를 다시 쓴다. */
export function offerAdmiralDraft(connectionId: string): string {
  const draft = readAdmiralDraft();
  if (offered?.draft === draft) return offered.id;
  offered?.channel?.close();
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const channel = openChannel(connectionId, id);
  const offer = offered = { draft, id, channel };
  let sent: CommodoreReferenceValue | undefined;
  if (channel) channel.onmessage = ({ data }: MessageEvent<"join" | DraftMessage | TakenMessage>) => {
    if (data === "join") {
      sent = draft.read();
      channel.postMessage({ value: sent, attachments: draft.attachments.transfer() } satisfies DraftMessage);
      return;
    }
    if (!data || !("taken" in data)) return;
    // 건넨 뒤에 고친 글은 본 창에 없는 글이므로 남긴다.
    if (draft.read() === sent) draft.set(EMPTY_REFERENCE_VALUE);
    draft.attachments.releaseSent(data.taken);
    channel.close();
    if (offered === offer) offered = null;
  };
  return id;
}

let taking: (() => void) | null = null;

/** 다른 창이 내놓은 초안을 지금 서버의 입력창 뒤에 잇는다. 쓰던 글과 첨부는 지우지 않고, 보내지도 않는다. */
export function takeAdmiralDraft(connectionId: string, id: string): void {
  taking?.();
  const channel = openChannel(connectionId, id);
  if (!channel) return;
  const target = readAdmiralDraft();
  const stop = () => {
    clearTimeout(timer);
    channel.close();
    if (taking === stop) taking = null;
  };
  const timer = setTimeout(stop, TAKE_TIMEOUT_MS);
  taking = stop;
  channel.onmessage = ({ data }: MessageEvent<"join" | DraftMessage | TakenMessage>) => {
    if (data === "join" || !data || !("value" in data)) return;
    // 그사이 서버를 바꿨으면 받지 않는다. 답하지 않으므로 초안은 내놓은 창에 남는다.
    if (readAdmiralDraft() === target) {
      const { text, references } = data.value;
      const current = target.read();
      if (text.trim()) target.set({
        text: current.text.trim() ? `${current.text}\n\n${text}` : text,
        references: current.text.trim() ? [...current.references, ...references] : references,
      });
      channel.postMessage({ taken: target.attachments.receive(data.attachments) } satisfies TakenMessage);
    }
    stop();
  };
  channel.postMessage("join");
}
