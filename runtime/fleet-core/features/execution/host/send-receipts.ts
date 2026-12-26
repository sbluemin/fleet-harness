import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { NOFOLLOW_FLAG, writeAtomicSync } from "@fleet-console/infra";
import { CLIENT_SEND_HEADER, type SendReceipt, type SendReceiptQuery } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import { z } from "zod";

export const receiptQuery = z.object({ clientSendId: z.uuid(), receiptKey: z.uuid(), prepare: z.boolean().optional() }).strict();
const outcome = z.object({
  position: z.object({ seq: z.number().int().positive(), at: z.number().int().nonnegative() }).optional(),
  humanId: z.string().optional(),
  notified: z.boolean().nullable().optional(),
  targets: z.array(z.object({ targetId: z.string(), outcome: z.enum(["sent", "skipped", "failed"]) })).optional(),
});
const record = z.object({
  id: z.uuid(), owner: z.string().optional(), at: z.number(), digest: z.string().optional(),
  status: z.enum(["missing", "pending", "accepted"]), result: outcome.optional(),
});
type Row = z.infer<typeof record>;
const retention = 7 * 24 * 60 * 60 * 1000;
const maxRecords = 2048;

export class ReceiptConflict extends Error {
  constructor(code: "send_in_progress" | "send_id_conflict") { super(code); }
}

/**
 * Only the lock-owning Console writes these records. Claim synchronously before
 * any await (including reference resolution and image claims). A crash between
 * delivery and confirmation leaves a pending claim, never permission to resend.
 */
export function createSendReceipts(dir: string, feature: "admiral" | "commodore" | "objectives") {
  const processing = new Set<string>();
  const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const file = () => path.join(dir, feature + "-send-receipts.json");
  function read(): Row[] {
    const name = file();
    const stat = fs.lstatSync(name, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("unsafe_send_receipts");
    let fd: number | undefined;
    try {
      fd = fs.openSync(name, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
      const cutoff = Date.now() - retention;
      return record.array().max(maxRecords).parse(JSON.parse(fs.readFileSync(fd, "utf8"))).filter(row => row.at >= cutoff);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
      // Preserve malformed or newer records. Never rename a replacement or a link.
      const current = fs.lstatSync(name);
      if (!current.isFile() || current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino) throw error;
      fs.renameSync(name, name + ".broken-" + randomUUID());
      return [];
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  function save(row: Row, rows = read()) {
    const recent = rows.filter(other => other.id !== row.id);
    // Never evict a live claim to admit a new request.
    const pending = recent.filter(other => other.status === "pending");
    if (pending.length >= maxRecords) throw new Error("send_receipts_full");
    const settled = recent.filter(other => other.status !== "pending").slice(0, maxRecords - 1 - pending.length);
    writeAtomicSync(file(), JSON.stringify([row, ...pending, ...settled]));
  }
  function query({ clientSendId: id, receiptKey, prepare }: SendReceiptQuery): SendReceipt {
    const rows = read();
    const row = rows.find(item => item.id === id);
    const owner = fingerprint(receiptKey);
    if (row && row.owner !== owner) return { status: "unknown" };
    if (row?.status === "pending" && !processing.has(id)) return { status: "unknown" };
    if (row) return { status: row.status, ...(row.result && { result: row.result }) };
    if (!prepare) return { status: "unknown" };
    save({ id, owner, at: Date.now(), status: "missing" }, rows);
    return { status: "missing" };
  }
  async function send(req: Pick<http.IncomingMessage, "headers">, operation: string, body: unknown, run: () => unknown, refused: (error: unknown) => boolean) {
    const id = z.uuid().safeParse(req.headers?.[CLIENT_SEND_HEADER]).data;
    const key = (body as { receiptKey?: string }).receiptKey;
    if (!id && key) throw new ReceiptConflict("send_id_conflict");
    if (!id) return run();
    const owner = key ? fingerprint(key) : undefined;
    const digest = fingerprint([operation, body]);
    const rows = read();
    const previous = rows.find(item => item.id === id);
    if (previous?.owner !== owner) throw new ReceiptConflict("send_id_conflict");
    if (previous?.digest && previous.digest !== digest) throw new ReceiptConflict("send_id_conflict");
    if (previous?.status === "accepted") return previous.result ?? { accepted: true };
    if (previous?.status === "pending") throw new ReceiptConflict("send_in_progress");
    const claim = { id, owner, digest, at: Date.now() };
    save({ ...claim, status: "pending" }, rows);
    processing.add(id);
    let value: unknown;
    try { value = await run(); }
    catch (error) {
      // Only a definitive refusal authorizes retry. An internal error might
      // have happened after the transcript or one broadcast target was written.
      if (refused(error)) save({ ...claim, status: "missing" });
      throw error;
    } finally { processing.delete(id); }
    const result = feature === "objectives" ? outcome.safeParse(value).data
      : outcome.safeParse({ position: (value as { entry?: unknown } | undefined)?.entry }).data;
    const delivered = operation !== "conversation/broadcast" || !result?.targets || result.targets.some(target => target.outcome === "sent");
    save({ ...claim, status: delivered ? "accepted" : "missing", ...(delivered && result ? { result } : {}) });
    return value;
  }
  return { query, send };
}
