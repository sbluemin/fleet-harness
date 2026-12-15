/** 목표 상세의 본문 탭. */
export const DETAIL_TABS = ["goal", "crew"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
/** 합쳐진 옛 탭 — 임무는 구성원 아래로, 결정사항과 옛 결과물 탭은 목표 아래로 갔다. 증거는 뷰어가 연다. */
const MERGED_TABS: Readonly<Record<string, DetailTab>> = { missions: "crew", decisions: "goal", results: "goal" };
export const detailTabOf = (value: string | undefined): DetailTab => (DETAIL_TABS as readonly string[]).includes(value ?? "") ? value as DetailTab : MERGED_TABS[value ?? ""] ?? "goal";
