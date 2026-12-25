import { openDesktopExternalUrl } from "../slots/external-open.js";

export interface OtherLinkAvailability {
  readonly canOffer: boolean;
  readonly viewOnly: boolean;
}

export function readOtherLinkAvailability(): OtherLinkAvailability {
  return { canOffer: true, viewOnly: false };
}

export function openOtherSurfaceLink(url: string, _gesture?: unknown): boolean {
  return openDesktopExternalUrl(url);
}
