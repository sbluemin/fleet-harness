import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import { worldCommodoreActorId } from "../../shared/world-actor-identity.js";
import type { WorldActorSpec } from "../../shared/world-types.js";
import type { WorldMessageResult } from "../deps.js";
import { hasStandupAgenda, type StandupCommodoreEntry } from "./standup-status-adapter.js";

export type MusterNoteRecipientStatus = "pending" | "sending" | "sent" | "failed" | "uncertain";

export interface MusterNoteRecipient {
  readonly commodoreId: string;
  readonly actorId: string;
  readonly name: string;
  readonly tone?: IdentityTone | undefined;
  readonly baseId?: number | undefined;
  readonly avatarState?: WorldActorSpec["state"] | undefined;
  readonly avatarActivity?: WorldActorSpec["activity"] | undefined;
  readonly avatarHat?: WorldActorSpec["hat"] | undefined;
  readonly hasAgenda: boolean;
}

export interface MusterNoteDeliveryEntry {
  readonly recipient: MusterNoteRecipient;
  readonly status: MusterNoteRecipientStatus;
  readonly error?: string | undefined;
}

export interface MusterNoteFrozenBatch {
  readonly message: string;
  readonly entries: readonly MusterNoteDeliveryEntry[];
}

export type MusterNoteDeliveryMode = "initial" | "retry-failed";

/**
 * 서버가 요청을 명확히 거절해 메시지가 기록되지 않았음이 확실한 오류만 `failed`로 본다.
 * `http_502`·네트워크 유실·타임아웃·알 수 없는 오류는 모두 `uncertain`으로 안전하게 분류한다.
 */
const DEFINITE_REJECTION_PATTERN =
  /^(?:unavailable|mention_target_gone|commodore_disabled|commodore_inactive|unknown_commodore|invalid_request|http_4(?:0[0-79]|1\d|2\d|3\d|51))(?:\b|$)|\bhttp[\s_:]+4(?:0[0-79]|1\d|2\d|3\d|51)\b/i;

export function classifyMusterNoteDeliveryFailure(
  error: string | undefined,
  threw: boolean,
): "failed" | "uncertain" {
  if (threw) return "uncertain";
  const trimmed = error?.trim() ?? "";
  return trimmed.length > 0 && DEFINITE_REJECTION_PATTERN.test(trimmed) ? "failed" : "uncertain";
}

/**
 * 전체 사령관 목록(`deps.readCommodores`)을 기준으로 점호 한마디 수신 후보를 구성한다.
 * `standupEntries`는 안건 필터(`agenda`)가 적용된 부분집합일 수 있으므로 보조 메타데이터로만 합친다.
 */
export function resolveMusterNoteRecipients(params: {
  readonly commodores?: readonly ConsoleCommodoreSummary[] | undefined;
  readonly standupEntries: readonly StandupCommodoreEntry[];
}): readonly MusterNoteRecipient[] {
  const { commodores, standupEntries } = params;
  const entryById = new Map(standupEntries.map((e) => [e.commodoreId, e] as const));
  const seen = new Set<string>();
  const recipients: MusterNoteRecipient[] = [];

  for (const commodore of commodores ?? []) {
    const id = commodore.commodoreId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const entry = entryById.get(id);
    recipients.push({
      commodoreId: id,
      actorId: entry?.actorId ?? worldCommodoreActorId(id),
      name: entry?.name || commodore.alias?.trim() || commodore.label?.trim() || id,
      tone: entry?.tone,
      baseId: entry?.baseId,
      avatarState: entry?.avatarState,
      avatarActivity: entry?.avatarActivity,
      avatarHat: entry ? entry.avatarHat : (commodore.world?.giftHat ?? null),
      hasAgenda: entry ? hasStandupAgenda(entry) : false,
    });
  }

  for (const entry of standupEntries) {
    if (!entry.commodoreId || seen.has(entry.commodoreId)) continue;
    seen.add(entry.commodoreId);
    recipients.push({
      commodoreId: entry.commodoreId,
      actorId: entry.actorId,
      name: entry.name,
      tone: entry.tone,
      baseId: entry.baseId,
      avatarState: entry.avatarState,
      avatarActivity: entry.avatarActivity,
      avatarHat: entry.avatarHat,
      hasAgenda: hasStandupAgenda(entry),
    });
  }

  return recipients;
}

export function createFrozenMusterNoteBatch(
  message: string,
  recipients: readonly MusterNoteRecipient[],
): MusterNoteFrozenBatch {
  return {
    message: message.trim(),
    entries: recipients.map((recipient) => ({ recipient, status: "pending" })),
  };
}

/**
 * 고정된 스냅샷을 기존 개별 전송(`sendMessageToCommodore`)으로 대상별 1회씩 순차 전달한다.
 * 이미 `sent` 또는 `uncertain` 상태인 대상은 어떤 경로로도 다시 호출하지 않는다.
 */
export async function executeMusterNoteBatch(params: {
  readonly batch: MusterNoteFrozenBatch;
  readonly mode: MusterNoteDeliveryMode;
  readonly sendMessageToCommodore: (commodoreId: string, text: string) => Promise<WorldMessageResult>;
  readonly onUpdate?: ((nextBatch: MusterNoteFrozenBatch) => void) | undefined;
}): Promise<MusterNoteFrozenBatch> {
  const { mode, sendMessageToCommodore, onUpdate } = params;
  let current = params.batch;
  const targetStatus: MusterNoteRecipientStatus = mode === "initial" ? "pending" : "failed";
  const targetIds = current.entries
    .filter((entry) => entry.status === targetStatus)
    .map((entry) => entry.recipient.commodoreId);

  const patch = (commodoreId: string, next: Partial<MusterNoteDeliveryEntry>) => {
    current = {
      ...current,
      entries: current.entries.map((entry) =>
        entry.recipient.commodoreId === commodoreId ? { ...entry, ...next } : entry,
      ),
    };
    onUpdate?.(current);
  };

  for (const commodoreId of targetIds) {
    const existing = current.entries.find((e) => e.recipient.commodoreId === commodoreId);
    if (!existing || existing.status !== targetStatus) continue;

    patch(commodoreId, { status: "sending", error: undefined });

    let result: WorldMessageResult | null = null;
    let threw = false;
    let thrownMessage: string | undefined;

    try {
      result = await sendMessageToCommodore(commodoreId, current.message);
    } catch (err) {
      threw = true;
      thrownMessage = err instanceof Error ? err.message : String(err ?? "");
    }

    if (!threw && result?.ok === true) {
      patch(commodoreId, { status: "sent", error: undefined });
    } else {
      const errorText = (threw ? thrownMessage : result?.error)?.trim() || undefined;
      patch(commodoreId, {
        status: classifyMusterNoteDeliveryFailure(errorText, threw),
        error: errorText,
      });
    }
  }

  return current;
}
