import type { ConversationPosition } from "@fleet-console/protocol/desktop/companion-resume";

function readingLine(log: HTMLElement): number {
  return log.getBoundingClientRect().top + log.clientTop + (parseFloat(getComputedStyle(log).paddingTop) || 0);
}

// Count UTF-16 units in the bubble so speaker labels outside it can differ between surfaces.
function textNodes(entry: HTMLElement) {
  return entry.ownerDocument.createTreeWalker(entry.querySelector(".group-chat-bubble") ?? entry, NodeFilter.SHOW_TEXT);
}

function visibleOffset(entry: HTMLElement, line: number): number | undefined {
  const walker = textNodes(entry);
  const range = entry.ownerDocument.createRange();
  if (!range.getClientRects) return undefined;
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length;
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    if (rects.length && rects[rects.length - 1]!.bottom > line) {
      // Find the first character on the visible line, even in one long unbroken text node.
      let low = 0;
      let high = length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        const rect = range.getClientRects()[0];
        if (rect && rect.bottom > line) high = mid;
        else low = mid + 1;
      }
      if (low < length) return offset + low;
    }
    offset += length;
  }
  return undefined;
}

export function captureConversationPosition(log: HTMLElement): ConversationPosition | undefined {
  if (!log.clientHeight || log.scrollHeight - log.clientHeight - log.scrollTop <= 1) return undefined;
  const line = readingLine(log);
  const bottom = log.getBoundingClientRect().bottom;
  for (const entry of log.querySelectorAll<HTMLElement>("[data-entry-id]")) {
    const entryId = entry.dataset.entryId;
    const box = entry.getBoundingClientRect();
    if (!entryId || !box.height || box.bottom <= line || box.top >= bottom) continue;
    const textOffset = box.top < line ? visibleOffset(entry, line) : undefined;
    return textOffset === undefined ? { entryId } : { entryId, textOffset };
  }
  return undefined;
}

export function conversationPositionTop(log: HTMLElement, row: HTMLElement, position: ConversationPosition): number {
  const entry = Array.from(row.querySelectorAll<HTMLElement>("[data-entry-id]"))
    .find((node) => node.dataset.entryId === position.entryId) ?? row;
  const origin = log.scrollTop - readingLine(log);
  let offset = position.textOffset;
  if (offset !== undefined && Number.isSafeInteger(offset) && offset >= 0) {
    const walker = textNodes(entry);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = (node as Text).length;
      if (offset < length) {
        const range = entry.ownerDocument.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getClientRects?.()[0];
        if (rect?.height) return origin + rect.top;
        break;
      }
      offset -= length;
    }
  }
  const box = entry.getBoundingClientRect();
  return origin + (box.height ? box.top : row.getBoundingClientRect().top);
}
