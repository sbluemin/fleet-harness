import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";

export function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

/**
 * 제독 데이터의 작은 JSON 원장 하나. 읽을 수 없으면 없는 것으로 시작하되,
 * 다음 저장이 덮지 않도록 원본을 `.broken-*`로 옮겨 둔다.
 */
export function createLedgerFile<S extends z.ZodTypeAny>(file: string, schema: S) {
  return {
    read(): z.output<S> | null {
      let raw: string;
      try { raw = fs.readFileSync(file, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[admiral] ledger unreadable: ${(error as Error).message}`);
        return null;
      }
      try { return schema.parse(JSON.parse(raw)); }
      catch {
        try { fs.renameSync(file, `${file}.broken-${Date.now()}-${randomUUID()}`); }
        catch { console.warn("[admiral] broken ledger could not be set aside"); }
        return null;
      }
    },
    write(value: z.input<S>): void {
      writeFileAtomic(file, JSON.stringify(value, null, 2));
    },
  };
}
