import { useMemo, type ReactElement, type ReactNode } from "react";
import { createConsoleAreaPopupSlot } from "@fleet-console/ui/console-area";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { useScreenSlots } from "../runtime/screen-context.js";
import { bindPopupLayerController } from "./modal-open-marker.js";

export interface ScreenPopupLayerProviderProps {
  /** `mountScreen(root, slots)`가 받은 화면 루트. `<html data-modal-open>`과 `<App />` 마운트 전 팝업 뿌리 기준이다. */
  readonly screenRoot?: HTMLElement | null;
  /**
   * 팝업 그리기 대상(계약 v0.42 6.3 규칙 1):
   * - `"console-area"`(기본값): 화면 문서 안 Console 영역(`.console-area > .console-area-popup-root`)에 그린다.
   * - `"layer"`: 페이지 위에 서야 하는 팝업 전용(`slots.popups`, 계약 6.3 규칙 2~5).
   */
  readonly target?: "console-area" | "layer";
  readonly children: ReactNode;
}

/**
 * 계약 v0.42 6.3 규칙 1: 기본값(`"console-area"`)에서는 화면 팝업을 화면 문서 안 Console 영역에 그려
 * 브라우저 칸 위로 넘치지 않고 외부 `slots.popups.hold/show`를 점유하지 않는다.
 * `target="layer"`일 때만 `slots.popups` 오버레이 층에 연결한다.
 */
export function ScreenPopupLayerProvider({
  screenRoot,
  target = "console-area",
  children,
}: ScreenPopupLayerProviderProps): ReactElement {
  const { popups } = useScreenSlots();
  const consoleAreaSlot = useMemo(
    () => createConsoleAreaPopupSlot(() => screenRoot ?? (typeof document !== "undefined" ? document.body : null)),
    [screenRoot],
  );
  const slot = target === "layer" ? popups : consoleAreaSlot;
  return (
    <PopupLayerProvider slot={slot} screenRoot={screenRoot} onController={bindPopupLayerController}>
      {children}
    </PopupLayerProvider>
  );
}
