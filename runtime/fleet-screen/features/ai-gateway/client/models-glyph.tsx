/** 모델 표식 — 겹친 레이어 세 장. 사이드바 「모델」 진입·폰 행·설정 안내가 같은 그림을 쓴다. */
export function ModelsGlyph({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 2.8 17 6.4 10 10 3 6.4Z" />
      <path d="M3.4 10.2 10 13.6l6.6-3.4" />
      <path d="M3.4 13.8 10 17.2l6.6-3.4" />
    </svg>
  );
}
