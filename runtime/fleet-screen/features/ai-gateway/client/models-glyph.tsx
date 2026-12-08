/**
 * 모델 표식 — 핀이 달린 칩 하나. 사이드바 「모델」 진입·폰 행·설정 안내가 같은 그림을 쓴다.
 * 「플러그인」의 네모 넷·겹친 레이어와 섞이지 않도록 한 덩어리 칩으로 둔다(같은 20칸·1.5 선 문법).
 */
export function ModelsGlyph({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="5" width="10" height="10" rx="2.2" />
      <rect x="8.2" y="8.2" width="3.6" height="3.6" rx="0.8" />
      <path d="M8 2.6v2.4M12 2.6v2.4M8 15v2.4M12 15v2.4M2.6 8h2.4M2.6 12h2.4M15 8h2.4M15 12h2.4" />
    </svg>
  );
}
