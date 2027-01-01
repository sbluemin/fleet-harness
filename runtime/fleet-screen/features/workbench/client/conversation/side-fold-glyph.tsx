/** 옆 칸을 제 쪽 화면 끝으로 접는 단추의 표시. 콘솔과 바탕화면이 함께 쓴다. */
export function SideFoldGlyph({ side }: { readonly side: "left" | "right" }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={side === "left" ? "M12.5 3v10M9.5 8h-7M5.3 5 2.5 8l2.8 3" : "M3.5 3v10M6.5 8h7M10.7 5l2.8 3-2.8 3"} />
    </svg>
  );
}
