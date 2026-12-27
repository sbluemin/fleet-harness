import type { WebContents } from "electron";
import type { OwnScreenComputerCapture } from "./computer-capture.js";
import { createOwnScreenStartNavigationHandler } from "./own-screen-controller.js";
import type { ScreenBridge } from "./screen-bridge.js";

/** 송출·캡처·연결은 창이 보이는지와 무관하게 같은 화면 문서를 따른다. */
export function createScreenSession(deps: {
  readonly capture: OwnScreenComputerCapture;
  readonly markDocumentNotReady: () => void;
  readonly cancelAllRelays: () => void;
  readonly closeSenderSockets: (sender: WebContents) => void;
}) {
  let current: WebContents | null = null;
  let detach: (() => void) | null = null;

  const attach = (contents: WebContents, bridge: ScreenBridge, windowId: string): void => {
    detach?.();
    const detachBridge = bridge.attach(contents, { role: "main", windowId });
    const detachCapture = deps.capture.attach(contents);
    current = contents;
    const reset = {
      clearComputerCapture: () => deps.capture.clear(),
      markDocumentNotReady: deps.markDocumentNotReady,
      cancelAllRelays: deps.cancelAllRelays,
      closeSenderSockets: () => deps.closeSenderSockets(contents),
    };
    const onNavigation = createOwnScreenStartNavigationHandler(reset);
    const onGone = (): void => {
      reset.clearComputerCapture();
      reset.markDocumentNotReady();
      reset.cancelAllRelays();
      reset.closeSenderSockets();
    };
    contents.on("did-start-navigation", onNavigation);
    contents.on("render-process-gone", onGone);
    detach = () => {
      current = null;
      detach = null;
      contents.off("did-start-navigation", onNavigation);
      contents.off("render-process-gone", onGone);
      onGone();
      detachCapture();
      detachBridge();
    };
  };

  return {
    attach,
    contents: () => current && !current.isDestroyed() ? current : null,
    detach: () => detach?.(),
  };
}
