import { createContext } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { ScreenWindowHost } from "../../../../slots/index.js";

export const WindowChatContext = createContext<{
  readonly talk: AdmiralTalk | null;
  readonly host: ScreenWindowHost;
  readonly flowRequest: ScreenWindowHost["initialTarget"]["flowRequest"];
  readonly enlarge: "can" | "on" | null;
  readonly quickSide: "left" | "right" | "center";
  readonly quickClosing: boolean;
  readonly quickRoot: HTMLElement | null;
  readonly onQuickHeight: (height: number) => void;
} | null>(null);
