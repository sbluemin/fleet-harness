import type { ReactElement, ReactNode } from "react";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { useScreenSlots } from "../runtime/screen-context.js";
import { bindPopupLayerController } from "./modal-open-marker.js";

export interface ScreenPopupLayerProviderProps {
  /** `mountScreen(root, slots)`가 받은 화면 루트. `<html data-modal-open>`을 달 문서의 기준이다. */
  readonly screenRoot?: HTMLElement | null;
  readonly children: ReactNode;
}

/**
 * `ScreenRuntimeProvider` 안에서 `useScreenSlots().popups`를 `@fleet-console/ui/popup-layer`의
 * `PopupLayerProvider`에 잇고, `modal-open-marker.ts`의 전역 어댑터를 바인딩한다.
 */
export function ScreenPopupLayerProvider({
  screenRoot,
  children,
}: ScreenPopupLayerProviderProps): ReactElement {
  const { popups } = useScreenSlots();
  return (
    <PopupLayerProvider slot={popups} screenRoot={screenRoot} onController={bindPopupLayerController}>
      {children}
    </PopupLayerProvider>
  );
}
