import { createContext } from "react";

/** 대화 기록의 참조와 OpenUI 카드를 현재 화면 안에서 여는 호스트. */
export const CommodoreLinkNavigation = createContext<{
  readonly openCommodore: (id: string) => void;
  readonly openObjective: (id: string) => void;
} | null>(null);
