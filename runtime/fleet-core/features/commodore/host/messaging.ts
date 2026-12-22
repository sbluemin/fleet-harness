import { randomUUID } from "node:crypto";
import { MAX_TRANSCRIPT_TEXT, type CommodoreTranscriptInput } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { imageByteLength, matchesAttachmentIds, type ResidentImage } from "../../execution/host/agent/resident-attachments.js";
import { validCommodoreImageId } from "./images.js";
import { safeErrorCode } from "./errors.js";
import type { CommodoreStore } from "./store.js";
import type { TaskforceStore } from "./taskforce/store.js";

export type ForwardedImage = ResidentImage;

export interface CommodoreMessageInput {
  readonly to: string;
  readonly text: string;
  readonly replyTo?: string;
  readonly attachmentIds?: readonly string[];
}

export interface CommodoreMessageTurn {
  readonly readAttachments: (ids: readonly string[]) => readonly ForwardedImage[];
  readonly readBriefImages: (ids: readonly string[]) => readonly ForwardedImage[];
  /** 이 턴이 그 사령관에게서 받은 말이 하나뿐이면 그 말의 id. */
  readonly answering?: ((peerId: string) => string | undefined) | undefined;
}

/** 제독 위임과 사령관 연락은 수신 기록이 깨움을 일으키기 전에 사본부터 확보한다. */
function appendWithImages(
  store: CommodoreStore,
  recipient: string,
  entry: Extract<CommodoreTranscriptInput, { kind: "message" | "received" }> & { messageId: string; imageBytes: number },
  images: readonly ForwardedImage[],
  fail: (code: string) => never = (code) => { throw new Error(code); },
) {
  if (!store.images.admit(recipient, entry.imageBytes)) return fail("attachment_budget_exceeded");
  if (!store.images.save(recipient, entry.messageId, images)) return fail("attachment_not_available");
  try {
    return store.transcriptAppend(recipient, entry);
  } catch (error) {
    try { store.images.remove(recipient, entry.messageId); } catch { /* 다음 정리 때 다시 거둔다. */ }
    throw error;
  }
}

/** 사람 메시지 API와 분리된 사령관 연락. 출처는 호출 세션의 귀속으로 정하고, 받는 기록이 깨움의 원천이다. */
export function createCommodoreMessenger(deps: {
  readonly store: CommodoreStore;
  readonly acceptsMessage: (id: string) => boolean;
  readonly assertWritable: (id: string) => void;
}) {
  return (from: string, input: CommodoreMessageInput, turn?: CommodoreMessageTurn) => {
    deps.assertWritable(from);
    const sender = deps.store.read(from);
    if (!sender) throw new Error("unknown_commodore");
    if (!input.text.trim() || input.text.length > MAX_TRANSCRIPT_TEXT) throw new Error("invalid_request");
    const attachmentIds = input.attachmentIds ?? [];
    if (attachmentIds.length > MAX_COMMODORE_MESSAGE_IMAGES) throw new Error("attachment_limit");
    if (new Set(attachmentIds).size !== attachmentIds.length) throw new Error("duplicate_attachment");
    if (attachmentIds.some((id) => !validCommodoreImageId(id))) throw new Error("attachment_not_available");
    const messageId = randomUUID();
    // 받은 말에 답하면서 무엇에 대한 답인지 빠뜨리는 일이 잦다. 하나로 정해질 때만 채운다.
    const replyTo = input.replyTo ?? turn?.answering?.(input.to);
    const recipient = deps.store.read(input.to);
    const to = { id: input.to, alias: recipient?.alias ?? "Commodore" };
    const body = {
      messageId, text: input.text, ...(replyTo ? { replyTo } : {}),
      ...(attachmentIds.length ? { attachments: attachmentIds.map((id) => ({ id })) } : {}),
    };
    let imageBytes: number | undefined;
    const fail = (code: string): never => {
      deps.store.transcriptAppend(from, { kind: "sent", ...body, ...(imageBytes !== undefined ? { imageBytes } : {}), to, ok: false, error: code });
      throw new Error(code);
    };
    // 자기 목표 이미지·이번 턴 첨부·이 사령관이 사람에게 받은 이전 턴 첨부만 보낼 수 있다. 남의 사령관 첨부·TaskForce·남의 목표·임의 경로는 거부한다.
    let images: readonly ForwardedImage[] = [];
    if (attachmentIds.length) {
      if (!turn) fail("attachment_not_available");
      try {
        images = resolveSendableImages(turn!, attachmentIds);
      } catch (error) {
        fail(safeErrorCode(error instanceof Error ? error.message : "", "attachment_not_available"));
      }
      if (!matchesAttachmentIds(images, attachmentIds)) fail("attachment_not_available");
      const bytes = imageByteLength(images);
      if (bytes > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) fail("attachment_budget_exceeded");
      imageBytes = bytes;
    }
    if (from === input.to) fail("self_target");
    if (!recipient) fail("unknown_commodore");
    try { deps.assertWritable(input.to); }
    catch { fail("commodore_stopping"); }
    if (!deps.acceptsMessage(input.to)) fail("commodore_unavailable");

    // 수신 기록이 확정된 뒤에만 송신 성공 줄과 영수증을 남긴다.
    const received = { kind: "received" as const, ...body, from: { id: from, alias: sender.alias ?? "Commodore" } };
    if (imageBytes === undefined) deps.store.transcriptAppend(input.to, received);
    else appendWithImages(deps.store, input.to, { ...received, imageBytes }, images, fail);
    deps.store.transcriptAppend(from, { kind: "sent", ...body, ...(imageBytes !== undefined ? { imageBytes } : {}), to, ok: true });
    return { messageId, to: input.to, delivered: true };
  };
}

/** 이번 턴 첨부를 먼저, 자기 목표 이미지를 다음에 — 한 ID는 한 곳에서만 찾는다. */
function resolveSendableImages(turn: CommodoreMessageTurn, ids: readonly string[]): readonly ForwardedImage[] {
  const found: ForwardedImage[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    try {
      const [image] = turn.readAttachments([id]);
      if (image && image.id === id) { found.push(image); continue; }
    } catch { /* 이번 턴 첨부가 아니면 목표로 넘어간다. */ }
    missing.push(id);
  }
  if (!missing.length) return found;
  const brief = turn.readBriefImages(missing);
  const byId = new Map(found.map((image) => [image.id, image]));
  for (const image of brief) byId.set(image.id, image);
  return ids.map((id) => {
    const image = byId.get(id);
    if (!image) throw new Error("attachment_not_available");
    return image;
  });
}

/**
 * 제독 1:1 위임 — 사람이 제독에게 보낸 이미지를 사령관 연락처럼 받는 쪽 보존 사본으로 두고,
 * 기록은 사람 메시지 모양(사본 ID)으로 남겨 턴 이미지 블록과 브리핑 복사가 사람 첨부와 같게 동작한다.
 */
export function appendAdmiralDelegation(
  store: CommodoreStore,
  commodoreId: string,
  input: { readonly text: string; readonly delegationId: string; readonly images?: readonly ForwardedImage[] },
) {
  const images = input.images ?? [];
  const entry = { kind: "message" as const, text: input.text, admiralDelegationId: input.delegationId };
  if (!images.length) return store.transcriptAppend(commodoreId, entry);
  return appendWithImages(store, commodoreId, {
    ...entry, messageId: randomUUID(), attachments: images.map(({ id }) => ({ id, preview: true as const })), imageBytes: imageByteLength(images),
  }, images);
}

/** 제독 TaskForce 위임 — 사람 게시와 같은 순서로 사본을 먼저 두고 원장을 덧붙인다. seq가 어긋나면 옮기고, append가 거절하면 거둔다. */
export function appendAdmiralTaskforceDelegation(
  taskforce: Pick<TaskforceStore, "read" | "append" | "saveImages" | "moveImages" | "removeImages">,
  taskforceId: string,
  input: { readonly text: string; readonly mentions: readonly string[]; readonly delegationId: string; readonly images?: readonly ForwardedImage[] },
) {
  const images = input.images ?? [];
  const provisional = (taskforce.read(taskforceId)?.lastSeq ?? 0) + 1;
  const saved = images.length
    ? taskforce.saveImages(taskforceId, provisional, images.map((image) => ({ name: image.id, mime: image.mime, bytes: image.bytes })))
    : [];
  let appended: ReturnType<TaskforceStore["append"]>;
  try {
    appended = taskforce.append(taskforceId, {
      speaker: { kind: "admiral" },
      text: input.text,
      mentions: input.mentions,
      admiralDelegationId: input.delegationId,
      ...(saved.length ? { images: saved } : {}),
    });
  } catch (error) {
    if (saved.length) taskforce.removeImages(taskforceId, provisional, saved.map((image) => image.id));
    throw error;
  }
  if (saved.length && appended.entry.seq !== provisional) taskforce.moveImages(taskforceId, provisional, appended.entry.seq);
  return appended;
}
