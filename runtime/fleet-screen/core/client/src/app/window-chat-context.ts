import { createContext } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { ScreenWindowHost } from "../../../../slots/index.js";

export const WindowChatContext = createContext<{
  readonly talk: AdmiralTalk | null;
  /** 퀵 입력이 사령관의 것이면 그 사령관. */
  readonly commodoreId: string | null;
  readonly host: ScreenWindowHost;
  readonly flowRequest: ScreenWindowHost["initialTarget"]["flowRequest"];
  readonly quickSide: "left" | "right" | "center";
  readonly quickClosing: boolean;
  readonly quickRoot: HTMLElement | null;
  readonly onQuickHeight: (height: number) => void;
} | null>(null);
