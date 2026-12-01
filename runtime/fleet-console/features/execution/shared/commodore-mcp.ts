import type { ConsoleMcpTool } from "./tools.js";

/** Only the Console host creates this identity. None of it comes from an MCP request. */
export interface CommodoreMcpIdentity {
  readonly role: "commodore";
  readonly ownerId: string;
  readonly leaseId: string;
}

/** Browser and Computer Use supply their existing resident handlers and cleanup to execution. */
export interface CommodoreMcpBinding {
  readonly tools: readonly ConsoleMcpTool[];
  readonly instructions?: string;
  endTurn(): void;
  dispose(): Promise<void>;
}

export type BindCommodoreMcp = (identity: CommodoreMcpIdentity) => CommodoreMcpBinding | null;
