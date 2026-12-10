/**
 * 레일의 사령관 설정 묶음(사령관 모델·지휘관 모델·작전 구역)이 저장에 실패하거나 다시 시도할 때 그 사실을 대화 본문의 실패 줄로 보낸다.
 * 묶음은 컨텍스트 레일 제공자가 그리고 실패 줄은 대화 칸(CommodoreChatPane)이 쥐고 있어, 둘 사이를 사령관 id로 잇는 작은 통로다.
 */
type Listener = (commodoreId: string, error: unknown) => void;

const listeners = new Set<Listener>();

/** `error`가 `null`이면 실패 줄을 비운다(새 시도를 시작했다). */
export function reportCommodoreSettingsOutcome(commodoreId: string, error: unknown): void {
  for (const listener of listeners) listener(commodoreId, error);
}

export function subscribeCommodoreSettingsOutcome(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
