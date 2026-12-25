import * as React from "react";

import { isRoutableHttpUrl, openDesktopExternalUrl } from "../slots/external-open.js";

export interface LinkOpenAt {
  readonly x: number;
  readonly y: number;
}

export interface LinkOpenChoice {
  readonly choose: (url: string, at: LinkOpenAt) => boolean;
  readonly card: React.ReactNode;
}

export interface LinkOpenChoiceTarget {
  readonly language: unknown;
  readonly commodoreId: string;
}

export interface LinkAvailability {
  readonly canOffer: boolean;
  readonly viewOnly: boolean;
}

const openExternalChoose = (url: string, _at: LinkOpenAt): boolean => openDesktopExternalUrl(url);

export function useLinkOpenChoice(_target: LinkOpenChoiceTarget): LinkOpenChoice {
  return {
    choose: openExternalChoose,
    card: null,
  };
}

export const CommodoreLinkChoiceContext = React.createContext<LinkOpenChoice["choose"] | null>(null);

export function CommodoreChatLinks({ children }: LinkOpenChoiceTarget & { readonly children: React.ReactNode }) {
  return (
    <CommodoreLinkChoiceContext.Provider value={openExternalChoose}>
      {children}
    </CommodoreLinkChoiceContext.Provider>
  );
}

export function openObjectiveLink(
  url: string,
  _gesture: unknown,
  _target: { readonly objectiveId: string; readonly openCompanion: () => void },
  _availability: LinkAvailability,
): boolean {
  return openDesktopExternalUrl(url);
}

export function createChatLinkInterceptor(
  choose: LinkOpenChoice["choose"],
  openDirect: (url: string, event: { readonly button: number; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly shiftKey: boolean; readonly altKey: boolean }) => boolean,
) {
  return (event: React.MouseEvent<HTMLElement>): void => {
    if (event.defaultPrevented) return;
    if (event.button !== 0 && event.button !== 1) return;
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href]") ?? null;
    if (!anchor || anchor.closest('[data-fleet-link="native"]')) return;
    const href = isRoutableHttpUrl(anchor.href, typeof window !== "undefined" ? window.location.origin : undefined);
    if (href === null) return;
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      if (!choose(href, { x: event.clientX, y: event.clientY })) return;
      event.preventDefault();
      return;
    }
    if (!openDirect(href, event)) return;
    event.preventDefault();
  };
}
