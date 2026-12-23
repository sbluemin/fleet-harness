import path from "node:path";
import { z } from "zod";
import type { AdmiralApproval } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { createLedgerFile } from "./ledger-file.js";
import { AdmiralRefusal } from "./refusal.js";

export const APPROVALS_FILE = "approvals.json";
const MAX_APPROVALS = 20;

const id = z.string().min(1);
const delegationFieldsSchema = z.object({
  goal: z.string().min(1),
  context: z.string().min(1),
  task: z.string().min(1),
  specification: z.string().min(1).optional(),
  constraints: z.string().min(1).optional(),
});
/** 위임 도구가 받은 한 줄. 승인하면 이 내용 그대로 다시 확인해 보낸다. */
const draftSchema = z.object({
  commodoreId: id.optional(), taskforceId: id.optional(), mentions: z.array(id).optional(), retryOf: id.optional(), request: z.string().min(1),
  fields: delegationFieldsSchema.optional(),
  theaterId: id.optional(), objectiveIds: z.array(id).optional(), attachmentIds: z.array(id).optional(),
  /** 이 위임이 대신하는 배. 승인하면 기다리는 진에서 빠진다. */
  shipId: id.optional(),
});
const approvalSchema = z.object({
  id, at: z.number(),
  /** 이 번호보다 뒤에 온 사람 말만 승인으로 받는다. */
  afterSeq: z.number().int().nonnegative(),
  messageSeq: z.number().int().positive().optional(),
  turnId: id.optional(),
  task: z.union([
    z.object({ id, title: z.string().optional(), description: z.string().optional(), emoji: z.string().optional() }),
    z.object({ title: z.string(), description: z.string(), emoji: z.string() }),
  ]),
  excludeIds: z.array(id).optional(),
  delegations: z.array(draftSchema).min(1),
  /** 보낼 위임의 번호를 미리 정해 둔다. 원장에 이 번호가 있으면 이미 나간 승인이다. */
  delegationIds: z.array(id).min(1),
  shown: z.object({ title: z.string(), description: z.string(), emoji: z.string(), aliases: z.array(z.string()) }),
}).refine((row) => row.delegationIds.length === row.delegations.length && row.shown.aliases.length === row.delegations.length);
const fileSchema = z.object({ version: z.literal(1), approvals: z.array(approvalSchema) });

export interface ApprovalReply {
  readonly approvalId: string;
  readonly drop: boolean;
  readonly chatSeq?: number;
}

export type HeldApproval = z.output<typeof approvalSchema>;

/** 사람의 승인을 기다리는 위임 묶음 — `admiral/approvals.json`. 승인하거나 버리면 사라진다. */
export function createApprovalLedger(deps: { readonly dataDir: string; readonly changed: () => void }) {
  const file = createLedgerFile(path.join(deps.dataDir, APPROVALS_FILE), fileSchema);
  let held: readonly HeldApproval[] = file.read()?.approvals ?? [];
  /** 지금 도는 턴이 새 요청으로 고쳐 쓰는 중일 수 있는 요청. 저장하지 않으므로 턴이 끝나거나 꺼지면 다시 보인다. */
  let revising: ReadonlySet<string> = new Set();
  // 카드 답은 해당 턴에서만 유효하다. 도구가 처리하기 전까지 원장은 건드리지 않는다.
  const replies = new Map<string, ApprovalReply>();
  let latestChatSeq = 0;
  const visible = () => held.filter((row) => !revising.has(row.id) && !replies.has(row.id));
  const save = (next: readonly HeldApproval[], hidden = revising) => {
    file.write({ version: 1, approvals: [...next] });
    held = next;
    revising = hidden;
    deps.changed();
  };
  return {
    all: () => held,
    count: () => visible().length,
    list: (): readonly AdmiralApproval[] => visible().map(({ id, at, task, delegations, shown }) => ({
      id, at, title: shown.title, description: shown.description, emoji: shown.emoji,
      ...("id" in task ? { taskId: task.id } : {}),
      items: delegations.map(({ commodoreId, taskforceId, request, fields }, index) => ({
        ...(commodoreId ? { commodoreId } : {}), ...(taskforceId ? { taskforceId } : {}), alias: shown.aliases[index]!, request,
        ...(fields ? { fields } : {}),
      })),
    })),
    get(approvalId: string): HeldApproval {
      const row = held.find((item) => item.id === approvalId);
      if (!row) throw new AdmiralRefusal("unknown_approval");
      return row;
    },
    /** 승인할 요청. 고쳐 쓰는 중이면 새 요청과 함께 나가지 않도록 거절하고, 별개의 일이었을 때 이미 보냈다고 말하지 않게 알려 준다. */
    ready(approvalId: string): HeldApproval {
      const row = this.get(approvalId);
      if (revising.has(row.id)) throw new AdmiralRefusal("approval_being_revised", { next: "Not sent: a newer request was made this turn. If that one replaces it, use drop: true. If not, it comes back after this turn, so say it still waits for approval." });
      return row;
    },
    pending: (id: string) => replies.get(id),
    reserve(reply: ApprovalReply): void {
      replies.set(reply.approvalId, reply);
      deps.changed();
    },
    release(reply: ApprovalReply): void {
      if (replies.get(reply.approvalId) !== reply) return;
      replies.delete(reply.approvalId);
      if (held.some((row) => row.id === reply.approvalId)) deps.changed();
    },
    /** 아직 도구가 처리하지 않은 답을 다음 사람 말에 붙인다. 앞 턴은 같은 카드를 더는 처리하거나 풀 수 없다. */
    followChat(seq: number): readonly ApprovalReply[] {
      latestChatSeq = seq;
      for (const [id, reply] of replies) replies.set(id, { ...reply, chatSeq: seq });
      return [...replies.values()];
    },
    forChat(seq: number) {
      return held.flatMap(({ id, shown }) => {
        const reply = replies.get(id);
        return reply?.chatSeq === seq ? [{ approvalId: id, title: shown.title, to: shown.aliases, drop: reply.drop }] : [];
      });
    },
    canAnswerInChat(id: string, seq: number): boolean {
      const reply = replies.get(id);
      return reply ? reply.chatSeq === seq : seq >= latestChatSeq;
    },
    /** `replacing`은 이 요청이 대신할 수 있는 앞 요청. 같은 쓰기에서 감춰 두 장이 함께 보이는 때가 없다. */
    add(row: HeldApproval, replacing: readonly string[] = []): void {
      if (held.length >= MAX_APPROVALS) throw new AdmiralRefusal("approval_limit", { limit: MAX_APPROVALS });
      save([...held, row], new Set([...revising, ...replacing]));
    },
    /** 턴이 끝났다. 제독이 치우지 않은 앞 요청은 잃지 않게 다시 보인다. */
    settleRevision(): void {
      const returning = held.some((row) => revising.has(row.id));
      revising = new Set();
      if (returning) deps.changed();
    },
    remove(approvalId: string): void {
      if (held.some((item) => item.id === approvalId)) save(held.filter((item) => item.id !== approvalId));
      replies.delete(approvalId);
    },
  };
}

export type ApprovalLedger = ReturnType<typeof createApprovalLedger>;
