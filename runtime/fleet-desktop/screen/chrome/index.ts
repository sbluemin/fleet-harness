export { AddressBar, type AddressBarProps } from "./AddressBar.js";
export { BrowserChrome, type BrowserChromeProps } from "./BrowserChrome.js";
export { createChromeTranslator, type ChromeTranslator } from "./messages.js";
export {
  activeTabOf,
  deriveAddressBarModel,
  deriveEmptyStageModel,
  deriveTabStripModel,
  hostOf,
  isAgentLocked,
  isChromeViewLocked,
  isSafeFaviconSrc,
  isSafeFrameSrc,
  shownSpaceOf,
  spaceHue,
  spaceInitial,
  spaceName,
  splitDisplayUrl,
  tabCountLabel,
  type AddressBarModel,
  type EmptyStageModel,
  type TabRowModel,
  type TabStripModel,
} from "./model.js";
export { mountBrowserChrome } from "./mount.js";
export { PageArea, type PageAreaProps } from "./PageArea.js";
export {
  contentRect,
  createRemoteInputSender,
  formatRemoteChord,
  isComposingKey,
  matchesConsoleShortcut,
  REMOTE_FRAME_ALIGN,
  toRemoteKeyEvent,
  toRemoteModifiers,
  toRemoteMouseEvent,
  toViewportPoint,
  type ChordInput,
  type ContentAlign,
  type CssSize,
  type DomKeySnapshot,
  type RemoteInputSender,
  type RemoteInputSenderOptions,
  type RemoteInputTransport,
  type ViewportBox,
} from "./remote-input.js";
export {
  buildChromeFrameStreamPath,
  CHROME_FRAME_STREAM_PATH_PREFIX,
  CHROME_REMOTE_FRAME_TAB_HEADER,
  CHROME_REMOTE_STREAM_CONTENT_TYPE,
  createAppSchemeRemoteFrameSource,
  resolveChromeRemoteStreamControl,
  type AppSchemeRemoteFrameSource,
  type AppSchemeRemoteFrameSourceOptions,
  type ChromeRemoteStreamControlFn,
  type ChromeRemoteStreamControlInput,
} from "./remote-frame-source.js";
export {
  bindRemoteFramePresence,
  computeRemoteViewportRect,
  evaluateRemotePresenceCanShowAt,
  formatRemoteBrowserTabTarget,
  isPointBlockedByPresenceRegions,
  normalizeRemoteViewportPoint,
  REMOTE_PRESENCE_ANCHOR,
  type BindRemoteFramePresenceInput,
  type RemoteFramePresenceBinding,
  type RemotePresenceCanShowInput,
} from "./remote-presence.js";
export { RemoteFrameStage, type RemoteFrameStageProps } from "./RemoteFrameStage.js";
export { TabStrip, type TabStripProps } from "./TabStrip.js";
export type {
  BrowserChromeHandle,
  BrowserPresenceActivityMode,
  BrowserPresenceAnchorRegistration,
  BrowserPresenceSurfaceLayer,
  BrowserPresenceTargetHandle,
  ChromeLocalModalRequest,
  ChromePopoverRequest,
  MountBrowserChromeDeps,
  PopupLayerSlot,
  RemoteFrameMeta,
  RemoteFramePacket,
  RemoteFrameSource,
} from "./types.js";
