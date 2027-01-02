// Slot definitions: what the shared screen asks its runtime to provide.
// The shapes in this file are fixed by docs/arch-transition-contract.md, section 6. Change them only through a contract revision.
import type { BrowserScreenshotSource } from "@fleet-console/protocol/desktop/browser-chrome";
import type { HomeUseKind } from "@fleet-console/protocol/desktop/home-use";
import type { ApiContractInfo } from "@fleet-console/protocol/api/contract";
import type { ConsoleUseWindowReport } from "@fleet-console/protocol/features/console-use/shared/contract";
import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import type {
  PresenceActivityClientPayload,
  PresenceClickClientPayload,
  PresenceCursorClientPayload,
} from "@fleet-console/protocol/foundation/presence/contract";
import type { ConsoleAccessPath, ConsoleManagementRelation, ConsoleLifecycleAction, ConsoleManagedLifecycle, ConsoleManagedPhase } from "@fleet-console/protocol/lifecycle/management";

export type * from "./window-host.js";

export interface ScreenSlots {
  readonly connections: ConnectionSlot;
  readonly shell: ShellSlot;
  readonly popups: PopupLayerSlot;
  readonly pages: PageSlot | null;
  readonly fonts: FontSlot;
  readonly updates: UpdateSlot | null;
}

export interface ScreenHandle { unmount(): void }
/** Signature of the assembly function `fleet-screen` exports as `mountScreen`. */
export type MountScreen = (root: HTMLElement, slots: ScreenSlots) => ScreenHandle;

/** A value the runtime owns and the screen reads. */
export interface SlotValue<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "unauthorized" | "incompatible" | "closed";

export type SocketKind = "chat" | "remote-stream" | "events";

export interface ServerConnection {
  /** Opaque, issued by the runtime. Carries no origin, fingerprint or credential. Stable for one server across app runs. At most 64 characters: it prefixes storage keys. */
  readonly id: string;
  /**
   * Optional durable machine identifier shared with the home Console's unified sidebar layout (`consoleId`:
   * `"home"` for this computer, known-hosts record id for a remote Console, or managed-console registration id).
   * Carries no origin, host, port, path, or fingerprint. When omitted, the screen falls back to `id`.
   */
  readonly machineId?: string;
  readonly accessPath?: ConsoleAccessPath;
  /** Set for a machine reached through another server: that server's `id`. The machine belongs to its fleet, and has no pairing of its own to rename or forget. */
  readonly fleetId?: string;
  readonly kind: "home" | "remote";
  readonly label: SlotValue<string>;
  /**
   * A second line of display text for the server's row. The runtime never puts the server's origin, host, port, address or
   * certificate fingerprint in it. The screen never parses it, sends it, or uses it in a storage key. Null when there is none.
   */
  readonly detail: SlotValue<string | null>;
  /**
   * The mark the runtime already draws for this server: one or two letters on one of the eight identity tones. Display only.
   * Null where the runtime has none; the screen then makes a mark from `label` and `id`.
   */
  readonly mark: SlotValue<{ readonly letters: string; readonly tone: "crimson" | "amber" | "moss" | "teal" | "cerulean" | "indigo" | "plum" | "rose" } | null>;
  readonly status: SlotValue<ConnectionStatus>;
  /** Null until the contract answer has been read. */
  readonly contract: SlotValue<ApiContractInfo | null>;
  /** What this attachment may do. `full` for the home server. Null until the runtime knows. */
  readonly access: SlotValue<"full" | "monitoring" | null>;
  /** `path` is a contract path, "/api/v1/...". */
  request(path: string, init?: RequestInit): Promise<Response>;
  /** Unified console real-time event stream (backed by one shared `"events"` WebSocket). Reconnection belongs to the connection, across `closed`, `unauthorized` and `incompatible` as well. */
  events(): ServerEventStream;
  /**
   * A socket for the given purpose. Ticket issue and credentials belong to the connection. `fields` and what comes back
   * in `grant` are listed per kind in section 7.2. Rejects with a `SocketOpenError`.
   */
  socket(kind: SocketKind, fields: Readonly<Record<string, string>>): Promise<OpenedSocket>;
  /**
   * An address the document may open directly: `<img>` and media, and a download link (`<a download>`) where the runtime
   * saves downloads. A relay answers a download only as an attachment (section 7, relay rule 6).
   * Desktop's app scheme tells a download apart by the `download=1` query of the path (a shared file opened with
   * "download" today), so the screen keeps that query on every download path it passes here.
   */
  mediaUrl(path: string): string;
  /**
   * From `closed`: attach again. From `incompatible`: check the contract once more (section 5). Called only from a
   * person's action; a no-op in any other status. `status` goes through `connecting`. Every runtime implements it.
   */
  reopen(): void;
}

/** Strictly typed client->server presence v1 frames permitted on the shared `"events"` WebSocket. */
export type PresenceClientFrame =
  | { readonly event: "presence:activity"; readonly data: PresenceActivityClientPayload }
  | { readonly event: "presence:cursor"; readonly data: PresenceCursorClientPayload }
  | { readonly event: "presence:click"; readonly data: PresenceClickClientPayload };

export interface ServerEventStream {
  on(event: string, listener: (data: string) => void): () => void;
  /**
   * Optional validated presence v1 upstream sender on the shared `"events"` WebSocket.
   * Only `presence:activity`, `presence:cursor`, and `presence:click` frames passing
   * protocol C->S allowlist validation are transmitted.
   */
  sendPresence?(frame: PresenceClientFrame): boolean;
  /** Offer this window for an agent to use, on the same socket. Null takes it back. False while the socket is not open. */
  offerConsoleWindow?(report: ConsoleUseWindowReport | null): boolean;
  readonly state: SlotValue<"connecting" | "open" | "closed">;
  close(): void;
}

export interface OpenedSocket {
  readonly socket: SocketLike;
  /** The ticket's success answer without `ticket` and `ttlMs`. */
  readonly grant: Readonly<Record<string, string | number>>;
}

/** What `ServerConnection.socket` rejects with. */
export interface SocketOpenError extends Error {
  /**
   * `refused`: the server refused the ticket; `code` is its error code. `unreachable`: the server was not reached, answered
   * 503, refused the upgrade, or the relay is at its limit (`code` "busy"). `unavailable`: the connection is `closed`,
   * `unauthorized` or `incompatible`, so nothing was asked; `code` is that status.
   */
  readonly kind: "refused" | "unreachable" | "unavailable";
  readonly code: string | null;
}

/**
 * Frames and a close that arrive after `socket()` resolved but before `onmessage` and `onclose` are set are kept and
 * delivered in order once they are. Binary frames arrive as `ArrayBuffer`.
 */
export interface SocketLike {
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onmessage: ((event: { readonly data: string | ArrayBuffer }) => void) | null;
  onclose: ((event: { readonly code: number; readonly reason: string }) => void) | null;
  onerror: (() => void) | null;
  readonly readyState: 0 | 1 | 2 | 3;
}

export interface ConnectionSlot {
  /** Every server this runtime is attached to. The list changes; a connection object for one server does not. */
  readonly all: SlotValue<readonly ServerConnection[]>;
  /** The server on this device, or the one the browser got its document from. Null when there is none. */
  readonly home: ServerConnection | null;
  /** Adding, pairing and forgetting servers. Null where the runtime has one fixed server (web). */
  readonly manage: ServerManagement | null;
  /**
   * The connection the runtime suggests showing first when the screen has no stored choice of its own
   * (after a reinstall, the server last shown). Read once at mount. Null when the runtime has no suggestion.
   */
  readonly preferred: string | null;
  /** Connection ids this runtime knows are not running as the screen starts. None of them is the first server shown. */
  readonly offline?: readonly string[];
}

/** What an addition of a server came to: one started with `ServerManagement.add`, or one the runtime started itself. */
export type ServerAddResult =
  /** The server is in `connections.all` under `id` (an existing `id` when the link was for a server already there). */
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      /**
       * One of: `pairing_target_invalid` (the link cannot be read), `pin_mismatch` (the certificate does not match the link's
       * fingerprint; nothing was sent), `unreachable` (not reached, or an answer outside the contract), `remote_link_rejected`
       * (join 401: the link expired or was used), `host_mismatch` (join 403), `paired_device_limit` (join 409),
       * `too_many_attempts` (join 429), `busy` (join 503), `remote_link_cookie_failed` (the server's cookie breaks the policy),
       * `remote_target_persist_failed` (the device could not store the server), `remote_host_is_self` (the link is for the
       * server this device already holds as its home), `approval_canceled` (the person cancelled the runtime's own confirmation,
       * such as the fingerprint check; the screen shows no failure for it). A runtime may also pass a code the server
       * gave. The screen treats the value as a code only: it shows its own sentence for the codes above and a general one for any
       * other value, and never shows the value itself.
       */
      readonly reason: string;
      /** The server's `Retry-After` in milliseconds, when it sent one (`too_many_attempts`, `busy`). */
      readonly retryAfterMs?: number;
    };

export interface ServerManagement {
  /** Read a pairing QR locally. Cancellation returns null. Only add() sends the link to the gateway. */
  readonly scanAccessLink?: (image?: File) => Promise<string | null>;
  /** Starts pairing from an access link or QR payload. Fingerprint confirmation is the runtime's own UI. */
  add(accessLink: string): Promise<ServerAddResult>;
  /**
   * Results of additions the runtime started itself, outside the screen: an access link the operating system handed to the app
   * (`fleet://join…`). The listener is called once per result, in the order they ended, so the same failure twice is reported
   * twice. A success is reported after `connections.all` holds its `id`. A result that ended before any listener was attached is
   * kept, the latest one only, and delivered to the next listener attached. Carries no link, token, origin or fingerprint.
   * Returns unsubscribe. Null where the runtime never starts an addition itself.
   */
  readonly onExternalAdd: ((listener: (result: ServerAddResult) => void) => () => void) | null;
  forget(id: string): Promise<void>;
  /** Change the label the person sees. The connection's `label` value follows. */
  rename(id: string, label: string): Promise<void>;
}

export interface ShellSlot {
  /** The host chooses touch navigation once. Folding changes only the layout inside it. */
  readonly mobile?: boolean;
  /** Which arrangement the screen uses: "compact" (phone), "wide" (workspace), or "auto" (follows the viewport width). Fixed for the life of the screen. */
  readonly layout?: "auto" | "compact" | "wide";
  /** Version of the app carrying this screen, for the help menu. Null in a browser tab. */
  readonly appVersion: string | null;
  readonly screenSource?: "served" | "bundled";
  /**
   * Path prefix under which this runtime serves the screen document: "/console" on the web and on Mobile, "" on Desktop, where
   * the document sits at the root of the app origin. Either "" or a string that starts with "/" and does not end with "/". Constant
   * for one mount. The screen uses this value, and nothing else, as its router base and for every history write.
   */
  readonly routeBase: string;
  /** The screen calls this once, after its first meaningful frame has painted. Null when the runtime does not wait for it. */
  readonly signalReady: (() => void) | null;
  /**
   * The language the screen is showing, as a BCP 47 tag ("en", "ko"). The screen calls it at mount and whenever it changes, so
   * that what the runtime draws itself (fingerprint confirmation, permission prompts, native menus) uses the same
   * language. The runtime remembers the last value for what it draws before a mount. Every runtime implements it; web does nothing.
   */
  setLocale(locale: string): void;
  /**
   * Tell the shell the active motion level ("light", "default", "smooth") so Desktop companion windows and native menus
   * stay in sync with global settings without storing a second copy.
   */
  setMotion?(motion: ConsoleMotionLevel): void;
  /** Safe window on a flat, unfolded inner display, in dp before the keyboard. Absent or null on other displays. */
  readonly foldWindow?: SlotValue<{ readonly width: number; readonly height: number } | null>;
  /** True only on Android gesture navigation where no tappable system buttons occupy the bottom edge. Absent or false elsewhere (3-button Android, iOS, web, Desktop). */
  readonly gestureNavigation?: SlotValue<boolean>;
  /** Areas the screen must keep clear: title-bar overlay, system bars, notches. CSS pixels. */
  readonly insets: SlotValue<{ readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }>;
  /**
   * Tell the shell which colours the screen is showing, so native surfaces can match. `surfaces` carries the colours behind
   * the tokens `SystemBars` names. Every colour (`background`, `foreground`, each `surfaces.*`) is sRGB hex, `#rrggbb` or
   * `#rrggbbaa`: the screen computes it and passes it in that form, and the test double refuses anything else. A runtime that
   * still receives a value in another form keeps its last valid value for that colour and applies the rest of the call.
   */
  setAppearance(appearance: {
    readonly scheme: "light" | "dark";
    readonly background: string;
    readonly foreground: string;
    readonly surfaces?: { readonly bg: string; readonly bgDeep: string; readonly surface: string; readonly scrim: string };
  }): void;
  /** System bars the screen draws behind. Null or absent where there are none. */
  readonly systemBars?: SystemBars | null;
  /** Preferences the runtime keeps for the device. Null or absent where the screen keeps them itself in browser storage. */
  readonly preferences?: DevicePreferences | null;
  /** Device-level key-value storage that outlives a change of document origin. Null where browser storage already does. */
  readonly storage: DeviceStorage | null;
  /** Open a link outside the screen. */
  openExternal(url: string): void;
  /** User-activated, home-only canonical document, checked by both core and Desktop main. */
  readonly openLocalPath?: ((path: string) => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>) | null;
  /** Window commands. Null where there is no window to command. */
  readonly window: WindowControls | null;
  /** Hardware or gesture "back". Null or absent where the platform has none. */
  readonly back?: BackNavigation | null;
  /** Start, restart and stop of a Console this runtime manages. Null elsewhere. */
  readonly managed: ManagedConsoleControls | null;
  /** Optional Desktop Companion controls (Desktop-only, experimental, off by default). Null/undefined outside Desktop. */
  readonly companion?: DesktopCompanionControls | null;
  /**
   * Optional web-to-app or OS deep-link (`fleet://browser`) handoff asking the screen to focus a conversation and open
   * Fleet Browser. A handoff that arrived before any listener was attached is kept (latest one only) and delivered to the
   * next listener attached. Null/undefined outside Desktop.
   */
  readonly onBrowserOpenHandoff?: ((listener: (payload: ShellBrowserOpenHandoff) => void) => () => void) | null;
}

export interface ShellBrowserOpenHandoff {
  readonly connectionId?: string | null;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
}

export type DesktopCompanionShortcutStatus = "registered" | "conflict" | "disabled";

export interface DesktopCompanionShortcutState {
  readonly enabled: boolean;
  readonly accelerator: string;
  readonly status: DesktopCompanionShortcutStatus;
}

/** 컴패니언에서 메인 창을 열 때 사령관·목표 대신 세울 화면. */
export type DesktopCompanionMainWindowScreen =
  | { readonly surface: "models"; readonly section?: "pool" | "providers" }
  | { readonly surface: "admiral" }
  /** 모든 사령관의 목표를 보는 플로우. */
  | { readonly surface: "flow" }
  /** 설정의 보관함. */
  | { readonly surface: "archive" }
  | { readonly surface: "taskforce"; readonly taskforceId: string };

/** 바탕화면과 콘솔 안의 제독이 함께 쓰는 크기와 움직임. 자리는 저마다 기억한다. */
export interface DesktopCompanionPreferences {
  readonly actorSize: "auto" | number;
  readonly motionMode: "calm" | "lively" | "still";
  readonly hideOnFullScreen: boolean;
  readonly stillOnBattery: boolean;
}

export interface DesktopCompanionBehavior {
  readonly preferences: DesktopCompanionPreferences;
  /** 배터리를 쓰는 동안이라 움직임을 멈춰 두었다. */
  readonly batteryStillActive: boolean;
}

export interface DesktopCompanionOpenChatInput {
  readonly connectionId?: string;
  readonly openMode?: "chat" | "ask" | "plan" | "deck";
  readonly notice?: { readonly kind: "approval" | "ask" | "review"; readonly id: string };
}

export interface DesktopCompanionOpenFlowInput {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly searchQuery?: string;
  readonly clearCommodoreFilter?: boolean;
  readonly whole?: boolean;
  readonly direct?: boolean;
}

/** 데스크톱 바탕화면에 꺼내 둔 제독의 상태. */
export interface DesktopOutAdmiral {
  /** 바탕화면에 꺼내 둔 상태. */
  readonly out: boolean;
  /** 콘솔의 상단 아바타를 흐리게 남긴다. 꺼내는 그림이 자리에 서기 전까지는 거짓이다. */
  readonly away: boolean;
}

/** 데스크톱 바탕화면에 꺼내 둔 사령관이나 단체방. */
export interface DesktopOutCommodore {
  readonly connectionId: string;
  /** 단체방이면 사이드바 줄의 이름(`taskforceRowId`)이다. */
  readonly commodoreId: string;
  /** 사이드바의 자리를 비웠다. */
  readonly away: boolean;
}

export interface DesktopCompanionControls {
  /** Whether Desktop Companion entry is allowed (always true on always-on Desktop shells). */
  readonly enabled: SlotValue<boolean>;
  setEnabled(enabled: boolean): void;
  /**
   * True when the Desktop shell runs the desktop companion Admiral continuously while the Console window is open.
   * Absent or false on older Desktop shells (which still rely on the in-Console Admiral while the main window is shown).
   */
  readonly alwaysOn?: boolean;
  /** Whether the Admiral stands on the desktop and whether its in-Console avatar should dim. Absent outside Desktop. */
  readonly admiralOut?: SlotValue<DesktopOutAdmiral> | null;
  /** Bring the Admiral out to the desktop or put it back in Console. `seat` is the avatar in CSS px of this document. */
  setAdmiralOut?(input: { readonly out: boolean; readonly seat?: { readonly x: number; readonly y: number; readonly size: number } }): void;
  /** The connection Desktop Companion follows: the WSL Console last used on this computer. Null or absent means the home Console. */
  readonly serverId?: SlotValue<string | null> | null;
  /** Enter Desktop Companion (legacy shells only). */
  enter(): void;
  /** Global summon/toggle shortcut state and update action (Desktop-only). */
  readonly shortcut?: SlotValue<DesktopCompanionShortcutState> | null;
  setShortcut?(input: { readonly enabled?: boolean; readonly accelerator?: string }): void;
  summonChat?(): void;
  /** Open the companion Admiral chat or deck for the specified server without unhiding a hidden Admiral. */
  openChat?(input: DesktopCompanionOpenChatInput): Promise<{ readonly ok: boolean }>;
  /** Open Flow inside the companion chat window for the specified server without unhiding a hidden Admiral. */
  openFlow?(input: DesktopCompanionOpenFlowInput): Promise<{ readonly ok: boolean }>;
  /** Leave or close Flow in the companion chat window. */
  closeFlow?(): void;
  /** Whether Flow is currently open inside the companion chat window. */
  readonly flowOpen?: SlotValue<boolean> | null;
  /** The connection whose Flow is currently open inside the companion chat window, or null when Flow is closed. */
  readonly flowConnectionId?: SlotValue<string | null> | null;
  /** Commodores and TaskForces standing on the desktop. Absent on Desktop shells that cannot take them out. */
  readonly outCommodores?: SlotValue<readonly DesktopOutCommodore[]> | null;
  /** How many Commodores can stand on the desktop at once. TaskForces are not counted. */
  readonly outCommodoreLimit?: number;
  /** `seat` is the sidebar avatar in CSS px of this document (foot center and size); without it the Commodore appears or leaves in place. */
  setCommodoreOut?(input: { readonly connectionId: string; readonly commodoreId: string; readonly out: boolean; readonly seat?: { readonly x: number; readonly y: number; readonly size: number } }): void;
  /** Subscribe to Commodores sent back from the desktop. The screen answers with `setCommodoreOut` and the sidebar seat. */
  readonly onCommodoreRecalled?: ((listener: (connectionId: string, commodoreId: string) => void) => () => void) | null;
  /** Tell the Desktop shell which Commodore conversation the Console window shows, so its replies are not repeated on the desktop. */
  reportViewedCommodore?(commodore: { readonly connectionId: string; readonly commodoreId: string } | null): void;
  /** Tell the Desktop shell whether a TaskForce standing on the desktop has replies the person has not read. */
  reportUnread?(input: { readonly connectionId: string; readonly commodoreId: string; readonly unread: boolean }): void;
  /** Tell the Desktop shell whether The World (and its 3D Admiral) is visible on screen in the main window. */
  setWorldVisible?(visible: boolean, active?: boolean): void;
  /** Subscribe to companion chat/Flow closure notifications so the main window can restore The World when Flow was opened from it. */
  readonly onFlowClosed?: ((listener: (connectionId?: string | null) => void) => () => void) | null;
  /** 저장된 크기와 움직임. 아직 읽지 못했으면 null이다. */
  readonly behavior?: SlotValue<DesktopCompanionBehavior | null> | null;
  setPreferences?(patch: Partial<DesktopCompanionPreferences>): void;
  /**
   * Subscribe to commodore/objective focus requests sent when opening the main window from Desktop Companion.
   * `screen`, when present, asks the main window to open that screen (the Models page, the Admiral, or a TaskForce) instead of a conversation.
   */
  readonly onFocusCommodore?: ((listener: (commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen | null, askId?: string) => void) => () => void) | null;
  /** Subscribe to Desktop Companion entry transitions (window close, global shortcut, tray) so the hidden main window can unload heavy 3D resources. */
  readonly onEnter?: ((listener: () => void) => () => void) | null;
}

export interface WindowControls {
  readonly state: SlotValue<{ readonly fullscreen: boolean; readonly maximized: boolean; readonly focused: boolean }>;
  minimize(): void;
  /** Show a hidden or minimized window again without taking focus. Absent where the runtime cannot. */
  reveal?(): Promise<void>;
  toggleMaximize(): void;
  close(): void;
  /** Non-null when the window has no native title bar and the screen draws the top strip under the native window buttons. */
  readonly titleBar: TitleBar | null;
}

export interface TitleBar {
  /** The height of the top strip as the screen designs it, in CSS pixels. The runtime lines the native window buttons up with it. */
  setBand(height: number): void;
  /**
   * Space the native window buttons take from the top strip, in CSS pixels of the screen document (already divided by zoom).
   * `bandHeight` is the height the runtime applied from the last `setBand`. `leading` and `trailing` are boxes measured from the
   * top-left and top-right corner, outer margin included; null when that corner is free (the other platform's side, fullscreen).
   * Changes on zoom and fullscreen.
   */
  readonly cutouts: SlotValue<{
    readonly bandHeight: number;
    readonly leading: { readonly width: number; readonly height: number } | null;
    readonly trailing: { readonly width: number; readonly height: number } | null;
  }>;
  /** Make the backdrop behind the native buttons transparent while a full-bleed surface reaches that corner. Null where the buttons have no backdrop. */
  readonly setBackdropTransparent: ((transparent: boolean) => void) | null;
}

export interface SystemBars {
  /** Which screen surface sits behind each bar now. The runtime paints the bar with that token's colour from the last `setAppearance`. */
  setSurfaces(surfaces: { readonly top: "bg" | "bg-deep" | "scrim"; readonly bottom: "bg" | "bg-deep" | "surface" | "scrim" }): void;
  /** Draw the screen under the system bars. `insets` then reports the bar sizes. */
  setEdgeToEdge(enabled: boolean): void;
}

export interface DevicePreferences {
  readonly colorMode: SlotValue<"system" | "dark" | "light">;
  setColorMode(mode: "system" | "dark" | "light"): void;
  readonly textSize: SlotValue<"small" | "default" | "large">;
  setTextSize(size: "small" | "default" | "large"): void;
  /** The operating system's colour scheme as the runtime resolved it: what "system" means now. */
  readonly systemScheme: SlotValue<"dark" | "light">;
}

export interface DeviceStorage {
  /** Synchronous: the runtime has loaded the stored values before it mounts the screen. */
  get(key: string): string | null;
  /**
   * Null removes the key. Written through to the device; the next `get` sees it at once. A runtime may cap the store;
   * a `set` over the cap throws, as `localStorage` does on quota, and is never dropped silently.
   */
  set(key: string, value: string | null): void;
}

export interface BackNavigation {
  /** The handler returns true when it consumed the event. Later registrations run first. */
  register(handler: () => boolean): () => void;
}

export interface ManagedServerState {
  readonly management?: ConsoleManagementRelation;
  readonly version?: string | null;
  readonly unverified?: boolean;
  readonly failure?: "download" | "install" | "start" | "other-owner" | "stop" | null;
  readonly lifecycle: ConsoleManagedLifecycle | null;
  readonly phase?: ConsoleManagedPhase | null;
  readonly actions: readonly ConsoleLifecycleAction[];
  /** What this machine may use of the computer that manages it. Absent for that computer itself, and a kind the machine cannot have is absent too. */
  readonly homeUse?: { readonly [kind in HomeUseKind]?: boolean };
}

export interface ManagedComputerStreamTarget {
  readonly targetId: string;
  readonly stream: MediaStream | null;
  readonly offscreen: boolean;
  readonly minimized?: boolean;
}

export interface ManagedRemoteStreamSender {
  syncComputerTargets(connectionId: string, targets: readonly ManagedComputerStreamTarget[]): void;
}

/** One place to install on: a server by SSH address, or a WSL distribution on this computer. Both kinds may share an address. */
export interface ServerSetupPlace { readonly via: "ssh" | "wsl"; readonly address: string; }
/** A place the add window can offer by name: a server in the person's SSH configuration, or a WSL distribution here. */
export interface ServerSetupCandidate extends ServerSetupPlace { readonly detail: string | null; }
export type ServerSetupStep = "check" | "choose" | "install" | "move" | "start" | "tunnel";
export interface ServerSetupFailure {
  readonly reason: "host-unknown" | "host-changed" | "auth" | "not-found" | "unreachable" | "os" | "arch" | "libc" | "disk"
    | "wsl2" | "occupied-cli" | "occupied-desktop" | "download" | "install" | "start" | "move" | "failed";
  /** What the server is, where the reason is about that. */
  readonly detail?: string;
  /** The key the person compares before trusting the server. */
  readonly fingerprint?: string;
  /** One line for the person to run in a terminal. Shown, never executed. */
  readonly command?: string;
}
export interface ServerSetupJob extends ServerSetupPlace {
  readonly step: ServerSetupStep;
  readonly stepStartedAt: number;
  /** Set where data is already there. The person moves it into this fleet or starts anew beside it. `inUse`: a Console they already use here. */
  readonly data?: { readonly inUse: boolean; readonly choice: "move" | "fresh" | null; readonly progress: { readonly done: number; readonly total: number } | null };
  readonly result: null
    | { readonly ok: true; readonly target: string; readonly autostart: boolean | null; readonly claudeMissing: boolean }
    | { readonly ok: false; readonly failure: ServerSetupFailure };
}

/** Installing and connecting a Console on a server over SSH or in a WSL distribution. A job goes on after the window that started it closes. */
export interface ServerSetupControls {
  /** Reads names only. Contacts no server and wakes no distribution. */
  candidates(): Promise<readonly ServerSetupCandidate[]>;
  readonly jobs: SlotValue<readonly ServerSetupJob[]>;
  /** Null when the address is not one. A stopped distribution starts, because the person asked for it. */
  connect(place: ServerSetupPlace): Promise<ServerSetupJob | null>;
  trust(address: string, fingerprint: string): Promise<boolean>;
  /** Answers a job at `choose`. */
  choose(place: ServerSetupPlace, move: boolean): Promise<boolean>;
  /** Drops a finished job once the person has read it. */
  dismiss(place: ServerSetupPlace): void;
  setAutostart(target: string, on: boolean): Promise<boolean>;
}

export interface ManagedConsoleControls {
  readonly states: SlotValue<ReadonlyMap<string, ManagedServerState>>;
  /** Connection ids this runtime manages (home, registered WSL). */
  readonly targets: SlotValue<readonly string[]>;
  run(target: string, action: "start" | "restart" | "stop"): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  /** Let a machine use this computer's browser, Chrome or tunnel, or stop it. Takes effect at once. */
  readonly setHomeUse?: ((target: string, kind: HomeUseKind, on: boolean) => Promise<boolean>) | null;
  /** Connect to a server over SSH again now, not at the next automatic try. Ends when the attempt does. Absent where the runtime keeps no such connection. */
  readonly reconnect?: ((target: string) => Promise<void>) | null;
  /** Ask the operating system for a permission a managed server needs, or open its settings page. Null where the runtime cannot. */
  readonly requestPermission: ((target: string, kind: "screen-recording" | "accessibility") => Promise<void>) | null;
  /** Null where this runtime cannot install Consoles on servers or in distributions. */
  readonly servers?: ServerSetupControls | null;
  /** Open the runtime's own details view of a managed server. Null where there is none. */
  readonly openDetails: ((target: string) => void) | null;
  /** Capture one window of this device for a managed server. `windowId` is the window's name as that server's API gives it. Null where the runtime cannot capture. */
  readonly captureWindow:
    | ((target: string, windowId: string) => Promise<{ readonly ok: true; readonly stream: MediaStream } | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" }>)
    | null;
  /** Managed Desktop remote stream sender port for Computer Use targets. Null outside managed capture runtimes. */
  readonly remoteStreamSender?: ManagedRemoteStreamSender | null;
}

export interface PopupLayerSlot {
  /** Portal target for popups. Null until the layer is ready; the screen renders no popup while it is null. */
  readonly root: SlotValue<HTMLElement | null>;
  /** Keep the layer shown and receiving input. Counted; call the returned function to release. */
  hold(): () => void;
  /**
   * Keep the layer shown for a popup that must not take over input: a toast, a tooltip, a floating button. Counted apart
   * from `hold`; call the returned function to release.
   */
  show(): () => void;
}

/** One Fleet Browser surface of one server. */
export interface PageSurface {
  /** `ServerConnection.id` of the server the surface belongs to. */
  readonly connectionId: string;
  /** The surface's identifier within that server, as the server's API names it. It does not name a space: one surface holds that server's spaces, and `selectSpace` picks among them. */
  readonly surfaceId: string;
}

export interface PageAttachment {
  readonly surface: PageSurface;
  readonly kind: "screenshot" | "annotation";
  readonly image: Blob;
  /** Only present when the runtime verified the document that produced the screenshot. */
  readonly source?: BrowserScreenshotSource;
}

export interface PageSlot {
  /** Size of the page area in the independent browser window, or null when closed. */
  readonly viewport: SlotValue<{ readonly width: number; readonly height: number } | null>;
  /** Select the space for the current or next browser window. */
  selectSpace(surface: PageSurface, spaceId: string): void;
  presentation(surface: PageSurface): SlotValue<"detached" | "none">;
  /** Open the window or bring the existing one to the front. */
  openWindow(surface: PageSurface): void;
  closeWindow(surface: PageSurface): void;
  /**
   * An image made in the runtime's chrome (a screenshot, an annotation) for the screen to attach to what the person is
   * writing. PNG. It goes only to the screen on this device. The listener returns true when the screen took it. Returns unsubscribe.
   */
  onAttachment(listener: (attachment: PageAttachment) => boolean): () => void;
  /**
   * Key chords the screen handles globally. While a native page view has focus the runtime takes these keys from the page
   * and delivers them to the screen document as ordinary keyboard events. Replaces the previous list.
   */
  setForwardedShortcuts(chords: readonly string[]): void;
}

export interface FontSlot {
  /**
   * Whether `listDeviceFonts()` can be called, known before calling it.
   * "granted": it answers without asking, so the screen calls it by itself.
   * "prompt": calling it asks the person, so the screen calls it only from a click.
   * "denied": the person declined; the screen shows how to undo that and draws no button.
   * "unavailable": this runtime cannot list fonts; the screen shows nothing.
   */
  readonly deviceFonts: SlotValue<"granted" | "prompt" | "denied" | "unavailable">;
  /** Font families installed on this device. Resolves null when the runtime cannot list them or the person declined. May ask for permission. */
  listDeviceFonts(): Promise<readonly { readonly family: string; readonly monospace: boolean }[] | null>;
  /** Families the entry bundles and has already made loadable. */
  readonly bundled: readonly string[];
  /** Font scale the operating system asks for (accessibility setting), 1 = default. */
  readonly scale: SlotValue<number>;
}

export type AppUpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "available"; readonly version: string }
  | { readonly phase: "downloading"; readonly version: string; readonly progress: number | null }
  | { readonly phase: "ready"; readonly version: string }
  | { readonly phase: "failed"; readonly reason: string };

export interface UpdateSlot {
  readonly state: SlotValue<AppUpdateState>;
  check(): Promise<void>;
  /** Null where the store or OS downloads by itself. */
  readonly download: (() => Promise<void>) | null;
  /** Install the downloaded update, or open the store page. */
  install(): Promise<void>;
}
