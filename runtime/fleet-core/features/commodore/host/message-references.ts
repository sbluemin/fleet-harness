import { z } from "zod";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import {
  MAX_COMMODORE_ENTITY_REFERENCES, MAX_COMMODORE_REFERENCES,
  type CommodoreMessageReference, type CommodoreMessageReferenceInput,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { tabReferenceSchema, toolReferenceSchema, toolReferenceTitle, type ComposerTools } from "../../execution/host/composer-tools.js";
import { CommodoreStoreError } from "./errors.js";
import { pluginIdSchema } from "./schemas/plugins.js";

const ids = z.string().min(1).max(128);
const messageReference = z.union([
  ids,
  z.object({ kind: z.literal("commodore"), id: ids }).strict(),
  z.object({ kind: z.literal("taskforce"), id: ids }).strict(),
  z.object({ kind: z.literal("operation"), id: ids }).strict(),
  z.object({ kind: z.literal("peerObjective"), id: ids, commodoreId: ids }).strict(),
  z.object({ kind: z.literal("plugin"), id: pluginIdSchema }).strict(),
  toolReferenceSchema,
  tabReferenceSchema.extend({ sourceDocumentId: ids.optional() }),
]) satisfies z.ZodType<CommodoreMessageReferenceInput>;
export const messageReferencesSchema = z.array(messageReference).min(1).max(MAX_COMMODORE_REFERENCES);

/** 제독은 소유한 목표가 없으므로 모든 목표의 소유 사령관을 명시한다. */
export function resolveMessageReferences(raw: string, referenceIds: readonly CommodoreMessageReferenceInput[], hooks: {
  commodoreId: string | null;
  composerTools?: ComposerTools;
  objective?: (id: string) => { id: string; commodoreId: string; title: string; removed?: unknown } | null;
  peer(id: string): { title: string; available: boolean } | null | undefined;
  taskforce?: (id: string) => { title: string } | null | undefined;
  operation?: (id: string) => { title: string; emoji: string } | null;
  plugin(id: string): string | null;
}) {
  const { commodoreId } = hooks;
  // 본문 속 참조 — 참조가 있으면 표식 글자 수와 참조 수가 같아야 하고, 목표·동료 사령관 합계는 상한 이내여야 한다.
  // 하나라도 어긋나면 기록에 남기지 않는다. 참조가 없으면 본문의 표식 글자는 지운다 — 브라우저가 이미지 섞인 서식 글을 복사할 때 만들어
  // 내는 글자라(새 세션·그룹 대화에서 붙여 보낸 말) 거절하지 않고, 지운 뒤 비면 빈 메시지와 같이 거절한다. 어느 쪽이든 검증하지
  // 않은 참조는 서지 않는다.
  const text = referenceIds.length ? raw : raw.split(CONVERSATION_REFERENCE_MARK).join("").trim();
  if (!text) throw new CommodoreStoreError("invalid_request");
  if (text.split(CONVERSATION_REFERENCE_MARK).length - 1 !== referenceIds.length) throw new CommodoreStoreError("invalid_request");
  const entityCount = referenceIds.filter((ref) => typeof ref === "string" || ref.kind === "commodore" || ref.kind === "taskforce" || ref.kind === "operation" || ref.kind === "peerObjective").length;
  if (entityCount > MAX_COMMODORE_ENTITY_REFERENCES) throw new CommodoreStoreError("invalid_request");
  const references: CommodoreMessageReference[] = referenceIds.map((ref) => {
    if (typeof ref === "string") {
      if (commodoreId === null) throw new CommodoreStoreError("invalid_request");
      const found = hooks.objective?.(ref);
      if (!found || found.removed) throw new CommodoreStoreError("unknown_objective");
      if (found.commodoreId !== commodoreId) throw new CommodoreStoreError("objective_owner_mismatch");
      return { id: found.id, title: found.title };
    }
    if (ref.kind === "tool" || ref.kind === "tab") {
      const title = toolReferenceTitle(hooks.composerTools, commodoreId, ref);
      if (title === null) throw new CommodoreStoreError("invalid_context_reference");
      // 캡처 문서는 전송 시점까지만 대조한다. 기록에는 일반 탭 참조만 남긴다.
      return ref.kind === "tab" ? { kind: "tab", id: ref.id, title } : { ...ref, title };
    }
    if (ref.kind === "commodore" || ref.kind === "peerObjective") {
      const owner = ref.kind === "peerObjective" ? ref.commodoreId : ref.id;
      if (owner === commodoreId) throw new CommodoreStoreError("self_target");
      const peer = hooks.peer(owner);
      if (!peer) throw new CommodoreStoreError("unknown_commodore");
      if (!peer.available) throw new CommodoreStoreError("commodore_unavailable");
      if (ref.kind === "peerObjective") {
        const found = hooks.objective?.(ref.id);
        if (!found || found.removed) throw new CommodoreStoreError("unknown_objective");
        if (found.commodoreId !== owner) throw new CommodoreStoreError("objective_owner_mismatch");
        return { ...ref, title: found.title };
      }
      return { kind: "commodore" as const, id: ref.id, title: peer.title };
    }
    if (ref.kind === "taskforce") {
      if (!hooks.taskforce) throw new CommodoreStoreError("invalid_request");
      const found = hooks.taskforce(ref.id);
      if (!found) throw new CommodoreStoreError("unknown_taskforce");
      return { kind: "taskforce" as const, id: ref.id, title: found.title };
    }
    if (ref.kind === "operation") {
      if (!hooks.operation) throw new CommodoreStoreError("invalid_request");
      const found = hooks.operation(ref.id);
      if (!found) throw new CommodoreStoreError("unknown_operation");
      return { kind: "operation" as const, id: ref.id, title: found.title, emoji: found.emoji };
    }
    const title = hooks.plugin(ref.id);
    if (!title) throw new CommodoreStoreError("plugin_not_found");
    return { kind: "plugin" as const, id: ref.id, title: title.slice(0, 200) };
  });
  if (new Set(references.map((ref) => `${ref.kind ?? "objective"}:${ref.id}`)).size !== references.length) {
    throw new CommodoreStoreError("invalid_request");
  }
  return { text, references };
}
