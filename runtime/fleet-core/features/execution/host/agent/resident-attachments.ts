import type { AttachmentHost } from "../../shared/agent.js";

export type ResidentImage = ReturnType<AttachmentHost["read"]>[number];

export function imageByteLength(images: readonly ResidentImage[]): number {
  return images.reduce((sum, image) => sum + image.bytes.byteLength, 0);
}

/** 첨부 ID와 모델에 실을 이미지 순서가 하나라도 어긋나면 일부만 전달하지 않는다. */
export function matchesAttachmentIds(images: readonly ResidentImage[], ids: readonly string[]): boolean {
  return images.length === ids.length && images.every((image, index) => image.id === ids[index]);
}

export function readClaimedImages(host: AttachmentHost | undefined, owner: string, messageId: string, ids: readonly string[]): readonly ResidentImage[] {
  const images = host?.read(owner, messageId);
  if (!images || !matchesAttachmentIds(images, ids)) throw new Error("attachment_not_found");
  return images;
}
