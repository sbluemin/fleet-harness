import type { RuntimeId } from "@fleet-console/agent-runtime/canonical";
import { z } from "zod";

export const roleRuntimeSchema = z.enum(["claude", "antigravity"]);
export type { RuntimeId };

/** Kept next to the model for compatibility with existing role records. Absent means Claude. */
export interface RoleModel {
  readonly runtime?: RuntimeId;
  readonly model: string;
  readonly effort?: string;
}

/** Provider model IDs are opaque; do not apply Claude aliases to another runtime. */
export const runtimeModelIdSchema = z.string().min(1).max(128).regex(/^[^\u0000- \u007f]+$/u);
