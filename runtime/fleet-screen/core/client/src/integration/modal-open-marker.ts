import type { PopupLayerController } from "@fleet-console/ui/popup-layer";

const MODAL_SELECTOR = '[aria-modal="true"]:not([hidden])';
const MODAL_OPEN_ATTRIBUTE = "data-modal-open";
const ADMIRAL_LAYER = ".console-admiral-layer";

/**
 * 차단형 오버레이가 떠 있는지를 `<html data-modal-open>` 한 속성으로 알린다. CSS는 이 속성을 읽는다.
 *
 * 같은 판정을 `body:has([aria-modal="true"]:not([hidden])) …`로 적으면 Chrome은 문서 어디서든 노드나
 * 글자가 바뀔 때마다 그 :has() 앵커(body)의 서브트리를 통째로 무효화한다. 채팅 스트리밍 델타와 입력창의
 * 글자 하나가 문서 전체 스타일 재계산이 되어, DOM이 커질수록 입력과 드래그가 끊겼다.
 *
 * - 팝업 층 부품으로 옮겨진 차단형 모달(`PopupPortal mode="modal" blocking`)은 `PopupLayerController` 카운터로 즉시 잡힌다.
 * - 이행 과도기 동안 메인 문서에 아직 직접 붙는 `[aria-modal="true"]`가 남아 있으므로,
 *   메인 문서의 `MutationObserver`와 카운터를 OR로 합쳐 `<html data-modal-open>`을 유지한다.
 * - 제독 창 안(플로우의 새 목표, 옮기기 확인)에만 모달이 떠 있으면 값이 `admiral`이다. 그때 제독 층은 물러나지 않는다.
 */
let activeController: PopupLayerController | null = null;

export function bindPopupLayerController(controller: PopupLayerController | null): void {
  activeController = controller;
}

/** 멈춤 오버레이 진입 시 팝업 층에 등록된 모든 메뉴·팝오버·선택 목록을 최상단부터 일괄 닫는다(`design.md` 2.3절). */
export function dismissPopupsForStopOverlay(): void {
  activeController?.dismissAllLayers();
}

/** 팝업 문서와 메인 문서 양쪽을 합쳐 차단형 모달이 열려 있는지 판정한다. */
export function hasOpenBlockingModal(documentFor: Document = document): boolean {
  if ((activeController?.getModalCount() ?? 0) > 0) return true;
  const popupDoc = activeController?.getPopupDocument();
  if (popupDoc && popupDoc !== documentFor && popupDoc.querySelector(MODAL_SELECTOR) !== null) return true;
  return documentFor.querySelector(MODAL_SELECTOR) !== null;
}

/**
 * 자기 표면(`ownSelector`)이 아닌 다른 차단형 모달이 열려 있는지 판정한다.
 * 메인 문서와 팝업 문서 양쪽의 `[aria-modal="true"]:not([hidden])`를 모두 확인한다.
 */
export function hasForeignBlockingModal(documentFor: Document, ownSelector: string): boolean {
  const docs: Document[] = [documentFor];
  const popupDoc = activeController?.getPopupDocument();
  if (popupDoc && popupDoc !== documentFor) docs.push(popupDoc);
  return docs.some((doc) =>
    [...doc.querySelectorAll(MODAL_SELECTOR)].some((element) => element.closest(ownSelector) === null),
  );
}

/** `FloatingWidgetLayer` 등 회피 영역 계산기가 메인 문서와 팝업 문서를 함께 읽도록 문서 목록을 돌려준다. */
export function getOverlayDocuments(documentFor: Document = document): readonly Document[] {
  const popupDoc = activeController?.getPopupDocument();
  return popupDoc && popupDoc !== documentFor ? [documentFor, popupDoc] : [documentFor];
}

export function installModalOpenMarker(
  documentFor: Document = document,
  controller?: PopupLayerController | null,
): () => void {
  const root = documentFor.documentElement;
  const source = () => controller ?? activeController;
  const sync = () => {
    const byCounter = (source()?.getModalCount() ?? 0) > 0;
    const byDom = documentFor.querySelector(MODAL_SELECTOR) !== null;
    if (!byCounter && !byDom) root.removeAttribute(MODAL_OPEN_ATTRIBUTE);
    else root.setAttribute(MODAL_OPEN_ATTRIBUTE, byCounter || hasForeignBlockingModal(documentFor, ADMIRAL_LAYER) ? "" : "admiral");
  };
  const mayCarryModal = (node: Node) =>
    node.nodeType === 1 && ((node as Element).hasAttribute("aria-modal") || (node as Element).querySelector("[aria-modal]") !== null);

  const observer = new MutationObserver((records) => {
    const open = root.hasAttribute(MODAL_OPEN_ATTRIBUTE);
    const relevant = records.some((record) => {
      if (record.type === "attributes") return true;
      // 열린 모달이 떨어져 나가면 닫힘이다. 닫힌 동안의 제거는 모달을 열 수 없다.
      if (open && [...record.removedNodes].some(mayCarryModal)) return true;
      return [...record.addedNodes].some(mayCarryModal);
    });
    if (relevant) sync();
  });
  observer.observe(documentFor.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-modal", "hidden"] });
  const unsubCounter = source()?.subscribeModalCount(sync);
  sync();
  return () => {
    unsubCounter?.();
    observer.disconnect();
    root.removeAttribute(MODAL_OPEN_ATTRIBUTE);
  };
}
