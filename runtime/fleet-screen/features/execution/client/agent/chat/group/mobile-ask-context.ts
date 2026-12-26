import { createContext, type ReactNode } from "react";
import type { AskCardEntry } from "../../../../shared/conversation/ask-card.js";

/** Only the mobile Commodore pane supplies transcript actions and answer copy. */
export const MobileAskContext = createContext<{
  action: (askId: string, answers: AskCardEntry["askAnswers"]) => ReactNode;
  selected: (count: number) => string;
  note: string;
  addNote: string;
} | null>(null);
