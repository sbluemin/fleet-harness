# Architecture Transition Contract

Working contract for splitting `runtime/fleet-console` into a screenless core and per-runtime screens. Five objectives work against it at once: integration (this document's owner), core, screen-web, desktop, mobile.

- **Status:** final, document revision v0.55, 2026-12-03. The revision counts edits to this document; it is not the API contract version, which `GET /api/v1/contract` reports as `{ "major": 1, "minor": 0 }` ([section 5](#5-api-contract-version)). Every item was checked against the final code of the pull request (`fa05e9bf9`); the [appendix](#appendix-where-each-section-lives-in-the-final-code) lists where each section lives. The package move: rename-only commits `4ddfb2cd6` and `ad1814780`, import specifiers repointed in `7d2dbf220` and `acb2453af`, buildable baseline `6dc8e0604`.
- **Where it lives:** `docs/arch-transition-contract.md` on `feat/arch-transition`. Only the integration objective edits it.
- **What final means:** no item is open. During the work, items marked **OPEN** were settled by the integration objective at the stated point; every one is settled, as the revision log records.
- **How it changes:** see [Changing this contract](#changing-this-contract). Revisions are listed at the [end](#revision-log).

Until the pull request merges, the `AGENTS.md` files on `canary` stay the rules for released code. Where this contract replaces one of those rules, the replacement is listed under [Rules this transition rewrites](#rules-this-transition-rewrites).

## 1. Goal and non-goals

An existing user — one who runs Fleet Desktop, or one who runs `fleet console` on its own — updates the usual way and lands on the new structure without doing anything else. `fleet-console` becomes a screenless core plus a shared screen package that each runtime imports and draws as its own screen.

In scope, all in one pull request: the package split; Desktop and Mobile shipping their own screen inside the app; several servers attached at once with seamless switching; replacement of the remote-access rules; removal of the coordinate workarounds between the screen and the Desktop shell; the Desktop window as one React document plus native page views plus a popup layer; the 1.7 GB screen document; CI.

Out of scope: native UI for any runtime; renaming the published package.

## 2. Packages

All under `runtime/`.

| Directory | Workspace name | Holds | Must not hold |
|---|---|---|---|
| `fleet-protocol` | `@fleet-console/protocol` (unchanged) | Versioned API contract; shell, lifecycle and release conventions; contracts shared by server and screen | Any import from outside the package |
| `fleet-core` | `@fleet-console/core` | Harness, API server, CLI | Screen code |
| `fleet-screen` | `@fleet-console/screen` | Feature screens, screen state, slot definitions, the assembly function, and the one shared implementation of connection behaviour (`@fleet-console/screen/connection`, [section 7.1](#71-remote-attach-credentials-flow-and-signals)) | Entry points, platform detection, platform code |
| `fleet-web` | `@fleet-console/web` | Browser entry, web slot implementations, compatibility folders for old Desktop and old Mobile apps | Feature screens |
| `fleet-desktop` | `@dotobokuri/fleet-desktop` (unchanged) | Electron main process, the Desktop entry and slot implementations, Fleet Browser chrome in React, the bundled screen | Core implementation |
| `fleet-mobile` | `@dotobokuri/fleet-mobile` (unchanged) | App shell and native modules, the Mobile entry and slot implementations, the bundled screen | Core implementation |
| `fleet-console` | `@dotobokuri/fleet-console` (unchanged) | No source. Packs the core build and the web build under the existing published name | Source files |

Beside these seven sits one leaf library, so `runtime/` holds eight directories:

| Directory | Workspace name | Holds | Must not hold |
|---|---|---|---|
| `fleet-openui` | `@fleet-console/openui` | The OpenUI judgment engine and its language guide: what a server tells a model and what a renderer accepts must be the same judgment, so both import this one copy | Anything that is not that engine; any import of another workspace package |

Layout rules for the move:

- **Path below the package root is preserved.** `runtime/fleet-console/<path>` becomes `runtime/<package>/<path>`: `core/host/**`, `features/<f>/host/**` and `cli/**` go to `fleet-core`; `core/client/src/**` and `features/<f>/client/**` go to `fleet-screen`; the browser entry files under `core/client/` (`index.html`, `vite.config.ts`, `public/`, the entry module) go to `fleet-web`. Relative imports inside one side keep working without edits.
- **`features/<f>/shared/**` is split by who reaches the file**, keeping the path: a file both the server side and the screen reach goes to `fleet-protocol/features/<f>/shared/**` (53 files); a file only the screen reaches goes to `fleet-screen/features/<f>/shared/**` (21); a file only the server reaches goes to `fleet-core/features/<f>/shared/**` (11). "Reaches" is transitive over the import graph of the base commit, tests excluded. A feature still owns its contract; nothing that belongs to no feature is newly collected in `fleet-protocol`.
- **Today's `foundation/*` workspace packages keep their names and move whole**, nested under one top-level package. A nested package follows the import rules of the top-level package that contains it.

  | Package | Went to | Why |
  |---|---|---|
  | `agent-runtime`, `process`, `infra`, `approval` | `fleet-core/foundation/` | Node code used by the server. |
  | `ui`, `markdown`, `font-picker` | `fleet-screen/foundation/` | Screen code. |
  | `lifecycle` | `fleet-protocol/foundation/lifecycle` | The lifecycle convention's observation and IO. Both the core and the Desktop main process must follow it instead of their own judgment, and it depends only on the protocol package and Node built-ins. It is a Node-only part of the protocol (see R1). |
  | `link`, `i18n` | `fleet-protocol/foundation/` | No dependency at all, and both sides reach them. |

- **A pure file both sides reach leaves its package for `fleet-protocol`**, path kept, so that no lane has to ask another to move it later: `foundation/infra/src/http/client-ports.ts`, `foundation/approval/contract.ts`, `foundation/font-picker/classify.ts`, `foundation/font-picker/system-fonts.ts`, `features/ai-gateway/runtime/src/model-family.ts`, `features/execution/client/composer-primitives/quotes.ts`. Other packages import a protocol file as `@fleet-console/protocol/<path below fleet-protocol, no extension>`.
- **A shared file only the screen reaches moves on to `fleet-screen`**, path kept, in a rename-only commit (`abe0aa1e5`): `features/execution/shared/{client-contract,composer-ports,notification-ports,notifications}.ts`, `features/execution/shared/conversation/types.ts`, `features/workspace/shared/{conversation-pill,expanded-surface,pane,console-state,mobile,navigation-ports,navigation}.ts` and `features/settings/shared/client-ports.ts`. They held React types and the screen's Markdown engine, which R1 keeps out of the protocol. `foundation/infra/src/http/client-ports.ts` stays in `fleet-protocol` as the bullet above says. The protocol package no longer depends on `react` or `@fleet-console/markdown`.
- **The browser entry files** (`index.html`, `vite.config.ts`, `public/`, `openui-devtools-stub.ts`) are at the root of `fleet-web`. The entry module is `src/main.tsx` in `fleet-web`; the screen assembly it calls is `mountScreen` in `fleet-screen` (`core/client/src/app/mount-screen.tsx`).
- **Tests follow the code they test.** Eleven test files used both the server and the screen at the move; their lanes split them, and none is left (their allow-list entries are gone, [section 3](#3-import-rules)).
- The file-level authority is the move map in the integration evidence directory (`move-map/commander/move-map.tsv`, 1,511 rows), with the imports that break a rule after the move listed in `violations.md`. That list was the first allow-list of [section 3](#3-import-rules); the list of record is now `scripts/package-boundary-allowlist.json`, and the table below is kept as the starting count:

  | Rule | Count | What | Burns it down |
  |---|---:|---|---|
  | R3 screen → core | 8 | DTO types from `@fleet-console/ai-gateway` (7), a type from `infra/http/catalog` (1) | core moves the types into the protocol, then screen-web repoints |
  | R2 core → screen | 0 | Was 2 (`markdown/openui-feedback`); gone with the move of the engine to `fleet-openui` | — |
  | R1 protocol → screen | 1 | `execution/shared/conversation/types.ts` → `markdown/openui` | core |
  | R1 npm imports in protocol | 13 files | `zod` (7), `react` (6) | core |
  | Tests that use both sides | 11 files | | the lane the test sits in |
  | R5 Desktop main → core | 2 | `@fleet-console/process` | desktop |

- Files move in **rename-only commits**, never mixed with a content change.

## 3. Import rules

Six rules. A check script (`scripts/check-package-boundary.mjs`, integration-owned; `pnpm check:package-boundary`, run on every pull request by `core-boundary.yml`) enforces them and the declared-exports rule below. Existing violations are on the allow-list `scripts/package-boundary-allowlist.json`, which may only shrink and must be empty in the final commit. Each entry names its rule, the importing file, the target and the lane that owns it; the lane removes the entry in the same hand-over that removes the import, and the check fails on an entry that no longer matches an import. At v0.30 the list had 50 entries: core 31 (R1 15, R2 16 in tests), screen-web 14 (R3 9, R1 5), desktop 5 (R1 3, R5 2). It has been empty since `ad73dad96`, and the final commit keeps it empty. A new entry needs a contract revision.

| # | Rule |
|---|---|
| R1 | `fleet-protocol` imports nothing outside itself: no workspace package and no npm package. Node built-ins are allowed only in its Node-only parts (`foundation/lifecycle/**` and files the check lists as Node-only); every other file uses no Node built-in and no DOM global, and runs unchanged in Node and in a browser. `fleet-screen` and the entry points never import a Node-only part. |
| R2 | `fleet-core` never imports `fleet-screen`, `fleet-web`, `fleet-desktop` or `fleet-mobile`. |
| R3 | `fleet-screen` never imports `fleet-core`, `fleet-web`, `fleet-desktop`, `fleet-mobile` or `fleet-console`. |
| R4 | An entry point (all of `fleet-web`; the renderer side of `fleet-desktop`; the web side of `fleet-mobile`) imports workspace code only from `fleet-screen`, `fleet-protocol` and its own package. |
| R5 | The Desktop main process imports workspace code only from `fleet-protocol` and its own package. |
| R6 | `fleet-openui` imports npm packages only, never another workspace package. `fleet-core` and `fleet-screen` may import it; `fleet-protocol` and the Desktop main process may not. |

The check tells the sides of `fleet-desktop` apart by folder: `screen/**` is the renderer (R4); `bridge/**` holds the Node-free types both sides load and imports only `fleet-protocol` (never a Node-only part) and its own package; everything else (`src/**`, `preload/**`) is the main process (R5). In `fleet-mobile`, `web/**` and `src/web/**` are the web side (R4).

A test that reads a fixed data file with `fs`, by a path relative to `import.meta.url`, is not importing: the rules above do not apply to that read, and the check does not look at it. Fixed data that tests on more than one side compare against lives in the protocol in a `vectors/` directory under `runtime/fleet-protocol/features/<feature>/shared/`, beside the contract it exercises (`shared/vectors/<topic>.json`, or `shared/<area>/vectors/<topic>.json`; the older `remote/vectors.json` stays where it is); it holds values only, is not in the package's `exports`, and product code never reads it.

Third-party npm packages are not restricted by R2–R5. `fleet-openui` is the only package both sides share outside the protocol; another shared leaf needs a contract revision, and a directory that collects unrelated shared code is not allowed. Packages are consumed through declared `exports` only; no source deep imports.

## 4. Ownership

A lane edits only the paths it owns. Needing a change elsewhere, or a change to this contract, goes to the Commodore as a consultation. Objectives do not message each other.

| Owner | Paths |
|---|---|
| core | `runtime/fleet-core/**`; `runtime/fleet-openui/**`; `runtime/fleet-protocol/**` except `desktop/**` and `api/**`; after the buildable baseline is announced, also `runtime/fleet-console/**` (the packaging package) and the pack scripts `scripts/pack-fleet-console-*.mjs`, `scripts/check-dist-*.mjs` |
| screen-web | `runtime/fleet-screen/**`, `runtime/fleet-web/**` |
| desktop | `runtime/fleet-desktop/**`, `runtime/fleet-protocol/desktop/**` |
| mobile | `runtime/fleet-mobile/**` |
| integration | this document; `runtime/fleet-protocol/api/**` and the protocol package's `package.json`/`tsconfig.json`; `pnpm-workspace.yaml`, root `package.json`, `pnpm-lock.yaml`, root lint and TypeScript configuration; `scripts/**` not listed above; `.github/**` (all CI workflows); root `AGENTS.md`, `docs/**`, `.claude/skills/**`, `.changelog.d/**` |

Clarifications:

- **Slot shapes are contract.** `runtime/fleet-screen/slots/index.ts` is created by integration, verbatim from [section 6](#6-slots), and belongs to screen-web from the buildable baseline on. Until the baseline is announced, integration changes the document and the file in one commit. After it, the order is: the revision lands in this document first, then screen-web changes the file to match in its next hand-over, and desktop and mobile build against the document in the meantime. The exported shapes change only through a contract revision, because desktop and mobile implement them.
- **Frozen surfaces inside owned paths.** Whatever is reachable through the published `./desktop-protocol` and `./access-protocol` exports is frozen for old shells ([section 9](#9-old-app-compatibility)). Their owner may add, not remove or change meaning.
- **Lockfile.** A lane changes `package.json` only in its own packages and commits the `pnpm-lock.yaml` that `pnpm install` produces. Integration resolves lockfile conflicts at intake by regenerating it; a lane never hand-edits it.
- **Package-level `AGENTS.md` and `README.md`** belong to the package's lane. Integration does the final sweep for stale paths.
- **Message catalogs** are edited by the lane that owns the screen the text appears on.
- **Tests** belong to the lane that owns the code under test.

## 5. API contract version

- The version is `major.minor`. The `1` in `/api/v1` is the major. v0 of this contract sets the first versioned API contract to **1.0**.
- Within a major the contract only grows. Removing a path or field, or changing its meaning, raises the major.
- `GET /api/v1/contract` answers:

  ```ts
  interface ApiContractInfo {
    readonly contract: { readonly major: number; readonly minor: number };
    readonly server: { readonly id: string; readonly version: string };
    readonly capabilities: readonly string[];
  }
  ```

  It is admitted like any other read. `server.id` is stable across restarts and port changes. It is what the server says about itself and is shown through the connection's `contract` value; it is never a routing key ([section 7](#7-transport-constants-shared-by-lanes)).
- The constants (`API_CONTRACT_MAJOR`, `API_CONTRACT_MINOR`, `API_CONTRACT_PATH`), `ApiContractInfo` and the judgment `judgeApiContract(answer, requiredMinor)` live in `runtime/fleet-protocol/api/contract.ts`, imported as `@fleet-console/protocol/api/contract`. The core lane raises the minor through a contract revision whenever it adds something a screen may depend on.
- A screen declares the minimum minor it needs. When a connection opens it reads the answer; a different major, or too small a minor, puts **that one connection** in `incompatible` and says which side to update. It never blocks the whole screen and never reloads the document.
- A server that predates this endpoint answers 404. The connection treats that as `incompatible` with "update the server".
- **`incompatible` is not final.** The person may have updated the server as the screen asked. An incompatible connection checks once more when the runtime wakes it (`wake()` on the shared connection: network back, app resumed, a managed server just came up) or when the person calls `reopen()`. If the answer is no longer incompatible — neither a 404 nor a version mismatch — the connection opens from the start, in the order of [section 7.1](#71-remote-attach-credentials-flow-and-signals) (join, then the contract). It never polls for this.

## 6. Slots

A slot is what the shared screen asks its runtime to provide. The screen never detects its platform from the user agent, a global, or a URL. What is forbidden is telling runtimes apart. Reading this device's operating-system keyboard conventions — ⌘ or Ctrl, copy-on-select on Windows, how a shortcut is displayed — is allowed in one module of `fleet-screen` and nowhere else: it is a fact about the device that a browser tab needs as well. Each entry builds the slots and passes them to the one assembly function:

```ts
// runtime/fleet-screen/slots/index.ts
export interface ScreenSlots {
  readonly connections: ConnectionSlot;
  readonly shell: ShellSlot;
  readonly popups: PopupLayerSlot;
  readonly pages: PageSlot | null;
  readonly fonts: FontSlot;
  readonly updates: UpdateSlot | null;
}

export interface ScreenHandle { unmount(): void }
export function mountScreen(root: HTMLElement, slots: ScreenSlots): ScreenHandle; // implemented by the screen-web lane; the type file exports its signature as `MountScreen`

/** A value the runtime owns and the screen reads. */
export interface SlotValue<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}
```

Conventions that hold for every slot:

- **Absent capability is `null`, never a platform name.** The screen branches on `slot.x === null`, not on what runtime it is in.
- **State is a `SlotValue`**; `get()` returns a stable reference until the value changes, so it can back `useSyncExternalStore`.
- **Additive, optional members** may be added by notice (see [Changing this contract](#changing-this-contract)). Anything else is a revision.
- Desktop-only and mobile-only code is imported only from the desktop and mobile entries. The web build contains none of it.
- **Screen routes stay clear of the relay.** Below `shell.routeBase`, no route of the screen starts with `/s/`, `/api/` or `/assets/`: at the root of an app origin those prefixes belong to the relay, the API and the bundle. (The Mobile gateway also keeps app control paths under `/app/` at its origin, which is why it serves the document under `/console`.) A test in `fleet-screen` keeps this.

### 6.1 Server connection

The screen's only path to a server. Screen code never calls `fetch` with a server path, never constructs `EventSource` or `WebSocket` for a server, and never derives a server address from `window.location`.

```ts
export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "unauthorized" | "incompatible" | "closed";

export interface ServerConnection {
  /** Opaque, issued by the runtime. Carries no origin, fingerprint or credential. Stable for one server across app runs. At most 64 characters: it prefixes storage keys. */
  readonly id: string;
  /**
   * Optional durable machine identifier shared with the home Console's unified sidebar layout (`consoleId`:
   * `"home"` for this computer, known-hosts record id for a remote Console, or managed-console registration id).
   * Carries no origin, host, port, path, or fingerprint. When omitted, the screen falls back to `id`.
   */
  readonly machineId?: string;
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
  /** Server-sent events. Reconnection belongs to the connection, across `closed`, `unauthorized` and `incompatible` as well. */
  events(path: string): ServerEventStream;
  /**
   * A socket for the given purpose. Ticket issue and credentials belong to the connection. `fields` and what comes back
   * in `grant` are listed per kind in section 7.2. Rejects with a `SocketOpenError`.
   */
  socket(kind: "terminal" | "chat", fields: Readonly<Record<string, string>>): Promise<OpenedSocket>;
  /**
   * An address the document may open directly: `<img>` and media, and a download link (`<a download>`) where the runtime
   * saves downloads. A relay answers a download only as an attachment ([section 7](#7-transport-constants-shared-by-lanes), relay rule 6).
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

export interface ServerEventStream {
  on(event: string, listener: (data: string) => void): () => void;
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
  /** The server on this device, or the one the browser got its document from. Null when there is none (Mobile). */
  readonly home: ServerConnection | null;
  /** Adding, pairing and forgetting servers. Null where the runtime has one fixed server (web). */
  readonly manage: ServerManagement | null;
  /**
   * The connection the runtime suggests showing first when the screen has no stored choice of its own
   * (after a reinstall, the server last shown). Read once at mount. Null when the runtime has no suggestion.
   */
  readonly preferred: string | null;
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
  /** Capture an access link with the device camera. Resolves null when the person cancels. Null where the runtime has no camera flow. */
  readonly scanAccessLink: (() => Promise<string | null>) | null;
}
```

Pairing again: `add` with a link to a server that is already registered re-pairs **that** connection and resolves with its existing id; the runtime decides "same server" from what it pinned. This is the way out of `unauthorized`. The connection object, its id and the screen state keyed by it survive; `status` goes back through `connecting`.

Who draws what:

- **`fleet-screen` draws the server list, the switching UI, the "add a server" form and the per-server status**, from `connections.all` and `manage`. No runtime builds its own server list or switcher.
- **A runtime draws only what only it can:** certificate fingerprint confirmation, QR capture (`scanAccessLink`), native permission prompts, WSL management.
- **Zero connections is a screen state.** When `connections.all` is empty (a Mobile app before its first pairing, where `home` is `null`), `fleet-screen` draws the first-run screen and offers `manage.add` and, when present, `manage.scanAccessLink`. The entry mounts the screen in that state; it does not put its own page in front.

- The runtime creates connections. The screen never learns another server's origin, host, port, address, certificate fingerprint or credentials — not as data and not as display text either (`detail` included). The screen tells servers apart by label, monogram, tint and status words, and must be able to do so when `detail` is null.
- **`access` is what the join success response said** ([section 7.1](#71-remote-attach-credentials-flow-and-signals)). The runtime sets `full` for the home server.
- **`closed` is left only by `reopen()`.** A connection the server's owner ended (`reclaimed`, [section 7.1](#71-remote-attach-credentials-flow-and-signals)) stays `closed`: `request`, `events` and `socket` on a closed connection fail without contacting the server, so a background fetch can never undo "disconnect". The screen draws "reconnect" on the row of a closed server and calls `reopen()` when the person presses it. The runtime remembers `closed` across app restarts and mounts the screen with the connection still closed. `reopen()` also serves `incompatible`, where it asks for one more contract check ([section 5](#5-api-contract-version)). The way out of `unauthorized` stays pairing again, and nothing else.
- **An event stream outlives a halt; a socket does not.** A `ServerEventStream` object stays valid while its connection is `closed`, `unauthorized` or `incompatible`: it contacts no server and delivers nothing, its listeners stay registered, and when the connection opens again the connection attaches the stream again. A socket is closed when the connection halts, and the consumer opens a new one afterwards.
- **Several connections stay alive at once.** Switching servers changes which one the screen shows; the document is not reloaded and the streams of the server that was left stay open.
- How the screen keeps per-server state (stores keyed by connection id) is internal to `fleet-screen`.
- Device preferences stay global. Storage keys tied to a server's data start with `c:<connectionId>:`, in browser storage and in `shell.storage` alike. On `manage.forget` the runtime removes that connection's `c:<connectionId>:` keys from `shell.storage`. The cap on `shell.storage` may differ between runtimes.

### 6.2 Window and shell

What the screen asks of the window it lives in.

```ts
export interface ShellSlot {
  /** Version of the app carrying this screen, for the help menu. Null in a browser tab. */
  readonly appVersion: string | null;
  /** Which arrangement the screen uses: "compact" (phone), "wide" (workspace), or "auto" (follows the viewport width). Fixed for the life of the screen. */
  readonly layout: "auto" | "compact" | "wide";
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
   * that what the runtime draws itself (fingerprint confirmation, QR capture, permission prompts, native menus) uses the same
   * language. The runtime remembers the last value for what it draws before a mount. Every runtime implements it; web does nothing.
   */
  setLocale(locale: string): void;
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
  /** System bars the screen draws behind. Null where there are none. */
  readonly systemBars: SystemBars | null;
  /** Preferences the runtime keeps for the device. Null where the screen keeps them itself in browser storage. */
  readonly preferences: DevicePreferences | null;
  /** Device-level key-value storage that outlives a change of document origin. Null where browser storage already does. */
  readonly storage: DeviceStorage | null;
  /** Open a link outside the screen. */
  openExternal(url: string): void;
  /** Window commands. Null where there is no window to command. */
  readonly window: WindowControls | null;
  /** Hardware or gesture "back". Null where the platform has none. */
  readonly back: BackNavigation | null;
  /** Start, restart and stop of a Console this runtime manages. Null elsewhere. */
  readonly managed: ManagedConsoleControls | null;
}

export interface WindowControls {
  readonly state: SlotValue<{ readonly fullscreen: boolean; readonly maximized: boolean; readonly focused: boolean }>;
  minimize(): void;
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
  readonly lifecycle: ConsoleManagedLifecycle | null;
  readonly actions: readonly ConsoleLifecycleAction[];
}

export interface ManagedConsoleControls {
  readonly states: SlotValue<ReadonlyMap<string, ManagedServerState>>;
  /** Connection ids this runtime manages (home, registered WSL). */
  readonly targets: SlotValue<readonly string[]>;
  run(target: string, action: "start" | "restart" | "stop"): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  /** Ask the operating system for a permission a managed server needs, or open its settings page. Null where the runtime cannot. */
  readonly requestPermission: ((target: string, kind: "screen-recording" | "accessibility") => Promise<void>) | null;
  /** Open the runtime's own flow for adding a managed server. Null where there is none. */
  readonly openAddManaged: (() => void) | null;
  /** Open the runtime's own details view of a managed server. Null where there is none. */
  readonly openDetails: ((target: string) => void) | null;
  /** Capture one window of this device for a managed server. `windowId` is the window's name as that server's API gives it. Null where the runtime cannot capture. */
  readonly captureWindow:
    | ((target: string, windowId: string) => Promise<{ readonly ok: true; readonly stream: MediaStream } | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" }>)
    | null;
}
```

- Lifecycle commands are judged by the runtime against **its own proof that it manages the target**, never against the document's origin. Commands from the document are parsed against the fixed action list above and a rate budget.
- The screen-web lane inventoried today's shell call sites (25 groups) against these shapes. Nineteen are covered or removed; the rest became the members `layout`, `signalReady`, `window.titleBar`, `preferences.systemScheme`, `managed.requestPermission` and, in [section 6.4](#64-page-slot), `setForwardedShortcuts`. `layout` is the only one every runtime must set: web `auto`, desktop `wide`, mobile `compact` unless the mobile lane decides otherwise. The screen never infers the arrangement from which slots are null.
- The global `fetch` interception the old boot schedule installed is removed without a slot.

### 6.3 Popup layer

Where menus, popovers, dialogs, toasts and tooltips are drawn. On Desktop a native page view is drawn above the screen document, so a popup that reached over a page host would be hidden behind the page. The popup layer is a surface the shell stacks **above** page views.

```ts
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
```

Rules:

1. **Popups are drawn in the console area; the layer is for what must sit over a page.** The screen draws its popups in its own document, inside the *console area*: the part of the screen document that is not given to a page host ([section 6.4](#64-page-slot)). The console area, not the document's viewport, is the containing block of a popup's fixed position and the reference of every size the screen asks about: width queries, viewport-relative lengths, and the box a popup is clamped to. A screen popup therefore never lies over a page, as none did while the Fleet Browser column stood outside the Console document. `popups.root` is the portal target only of a popup that cannot be kept inside the console area. The screen decides that once, when the popup opens; it never moves an open popup between documents. Where the runtime draws the popups of its own chrome is its own ([section 6.4](#64-page-slot)); it may use the layer.
2. **Congruent viewports.** The layer's viewport has the same size, origin and zoom as the screen document's viewport. A rectangle measured in the screen document is valid in the layer without conversion. Keeping this true is the runtime's duty; no coordinate crosses the slot.
3. **`hold()` brackets a popup's life.** While the count is above zero the layer is visible and takes input over its whole area; a press outside every popup reaches the screen's own dismiss handling in the layer. At zero the layer takes no input and what is below it does.
4. **`show()` is for popups that stay out of the way.** While the hold count is zero and the show count is above zero, the layer takes pointer input only over elements of the layer document that accept it (CSS `pointer-events` other than `none`); everywhere else, and over a popup with `pointer-events: none`, input goes to what is below. The runtime keeps `root` itself from taking input. A popup raised with `show()` alone never takes keyboard focus: when the person presses a button in it, focus stays where it was. A popup that needs typed input uses `hold()`. On web and mobile the layer is the same document, so `show()` does nothing.
5. **The layer may be another document.** Popup code uses `element.ownerDocument` and its `defaultView`, never the global `document` or `window`, for listeners, focus and measurement. The runtime guarantees the layer document carries the same stylesheets and the same origin as the screen document. The attributes on the layer document's `<html>` that styles depend on — `data-theme`, `lang`, `data-view-mode` — are the screen's to keep: it mirrors the screen document's values onto the layer document and updates them when they change.
6. **The cover marker is gone.** `data-covers-native-view`, `NATIVE_VIEW_COVER_SELECTOR` and the observer in `foundation/ui/native-view.ts` are removed from `fleet-screen`. They are already dead: no released shell since Desktop 0.33.0 reads the marker.

Implementations: web and mobile return an element in the same document and a no-op `hold`. Desktop returns the root of its popup-layer surface. The legacy web implementation for old Desktop shells is described in [section 9](#9-old-app-compatibility).

### 6.4 Page slot

The one place where a Fleet Browser surface meets the screen, and the **only coordinate seam** between the shared screen and the Desktop body.

```ts
/** One Fleet Browser surface of one server. */
export interface PageSurface {
  /** `ServerConnection.id` of the server the surface belongs to. */
  readonly connectionId: string;
  /** The surface's identifier within that server, as the server's API names it. It does not name a space: one surface holds that server's spaces, and `selectSpace` picks among them. */
  readonly surfaceId: string;
}

export interface PageSlot {
  /**
   * Put the surface where `host` is. The screen lays `host` out with ordinary CSS and keeps it mounted
   * while the surface should show. Returns detach.
   */
  attach(surface: PageSurface, host: HTMLElement): () => void;
  /** Size of the page area the runtime applied inside the host, in CSS pixels. Null while nothing is attached. */
  readonly viewport: SlotValue<{ readonly width: number; readonly height: number } | null>;
  /**
   * Choose which space of a surface is shown, whether or not the surface is attached. A detached browser window follows it,
   * and so does the next open of a closed column. `spaceId` is the space's identifier as that server's API names it.
   */
  selectSpace(surface: PageSurface, spaceId: string): void;
  /** Where the surface is shown now: in a host the screen attached, in a detached window the runtime owns, or nowhere. */
  presentation(surface: PageSurface): SlotValue<"attached" | "detached" | "none">;
  /** Bring the surface's detached window to the front. Does nothing unless the surface is detached. */
  focusWindow(surface: PageSurface): void;
  /** Close the surface's detached window, with the same result as the person pressing that window's own close button. Does nothing unless the surface is detached. */
  closeWindow(surface: PageSurface): void;
  /**
   * The runtime asks the screen to show or hide a surface's host. It is a request: the screen answers with `attach` or by
   * calling the detach function. Returns unsubscribe.
   */
  onHostRequest(listener: (request: { readonly surface: PageSurface; readonly action: "show" | "hide" }) => void): () => void;
  /**
   * An image made in the runtime's chrome (a screenshot, an annotation) for the screen to attach to what the person is
   * writing. PNG. It goes only to the screen on this device. The listener returns true when the screen took it. Returns unsubscribe.
   */
  onAttachment(listener: (attachment: { readonly surface: PageSurface; readonly kind: "screenshot" | "annotation"; readonly image: Blob }) => boolean): () => void;
  /**
   * Key chords the screen handles globally. While a native page view has focus the runtime takes these keys from the page
   * and delivers them to the screen document as ordinary keyboard events. Replaces the previous list.
   */
  setForwardedShortcuts(chords: readonly string[]): void;
}
```

What the host holds: **the whole Fleet Browser surface, chrome included.** Inside `host` the runtime mounts its own React root and draws the browser chrome (tabs, address bar, rails); the native page view goes in what is left. `viewport` is the size of that page area, not of the host.

| Belongs to the screen | Belongs to the runtime |
|---|---|
| Where the host sits: column widths, divider dragging, showing and hiding the surface | Everything inside the host: chrome, the page area, the native page view and its bounds |
| Choosing which surface of which connection to show, and which space of it (`selectSpace`) | Detached browser windows |
| | A remote server's view-only and remote-control surfaces: they arrive through the same `attach`, and the runtime draws the relayed frames in the page area |

Rules:

1. **The runtime owns the size.** The screen never measures a surface host, never sends a rectangle, and never tells a page how large to be. It gives `host` a place in the layout; the runtime observes that element and applies the bounds. When the screen needs the size (to scale a remote view, for instance) it reads `viewport`.
2. **One surface per host, one host per surface.** Attaching a surface that is attached elsewhere moves it.
3. **Hidden means detached.** The screen detaches when the surface should not show; it does not move the host off-screen or zero its size to hide it.
4. **Popups never negotiate with pages.** Anything that must appear above a page goes to the popup layer.
5. **Detaching is the runtime's act; the column is the screen's.** "Detach into a window" in the chrome runs at once in the runtime. When `presentation` stops being `attached` the screen collapses the host. Closing the detached window makes the runtime set `none` and then send a `show` request. Attaching a surface that is detached brings it back into the column. Remote surfaces behave the same way.
6. **Whether a surface is open, and whether it sits in a column or a window, is state of this device.** The new screen and the runtimes do not use the server's surface state, its window commands or `browser:attach` for it; those stay served only under [section 9](#9-old-app-compatibility).
7. `pages` is `null` where the runtime has no native page views. The screen then shows the feature's non-native presentation (remote viewer or nothing), decided by server capabilities.

The measuring of `host` and the bounds message to the main process live entirely inside `fleet-desktop`.

### 6.5 Fonts

```ts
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
  /** Font scale the operating system asks for (accessibility setting), 1 = default. The person's own text-size choice is `shell.preferences.textSize`. */
  readonly scale: SlotValue<number>;
}
```

`deviceFonts` keeps today's behaviour: canary loads the list by itself when it is already allowed and draws no button in a browser without the API, and neither can be decided by calling `listDeviceFonts()` first. Web reads the Permissions API, Mobile answers the constant `"unavailable"`, Desktop answers per window.

The screen never asks a server for the fonts of the device it is drawn on. A server's own font list stays an API of that server for settings that concern the server.

### 6.6 Updates

Updates of **the app carrying the screen**. Updating a server is an API of that server's connection, not this slot. `updates` is `null` in a browser tab.

```ts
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
```

### 6.7 Theme tokens for runtime-owned documents

A runtime document that does not mount `fleet-screen` — the Desktop's detached browser window, for instance — takes the theme from one place: `@fleet-console/screen/theme.css`, declared in the screen package's `exports` by the screen-web lane. The document sets `data-theme` and `data-view-mode="desktop"` on `<html>`. What it may rely on from that stylesheet is CSS custom properties, `color-scheme` and `@font-face` declarations, and nothing else: no selector, layout or component style of the screen is contract.

## 7. Transport constants shared by lanes

How a runtime reaches a server sits behind `ServerConnection` and belongs to that runtime's lane. These literals are fixed here because more than one lane must agree on them. They come from the Electron transport measurements of objective `deca1451` (macOS, Electron 43.1.0; Windows and Linux not measured then — the desktop lane measures them now).

| Item | Value |
|---|---|
| Web | Same origin as its server. One connection, `kind: "home"`. Browser cookies as today. |
| Desktop document origin | `fleet-desktop://app` |
| Desktop HTTP and SSE | Same-origin `/s/<connectionId>/api/v1/…`, relayed in the main process. A remote server is reached over Node TLS sockets that the relay opens per connection and checks against that connection's pinned fingerprint. Not Electron's `net` stack: Chromium decides a certificate per host, and in the Windows measurement that decision mixed ports and WSL servers on one host. The relay does not use the operating system's proxy settings. Home and WSL servers are on loopback and are reached over plain HTTP from the main process. Credentials live only in the main process. The management proof is attached only to the main process's own management calls, never to a relayed document request or a socket ticket request: the relay passes on from the document only allow-listed standard request headers and sets `Sec-Fetch-Site: same-origin` on every request it relays. |
| Desktop terminal and chat sockets | Relayed by the main process, like HTTP and SSE: a remote socket is upgraded on the same per-connection fingerprint-pinned TLS socket. The document reaches only the app origin: a socket the document opened to a server itself would tell it that server's host and port. `SocketLike` is unchanged; how the relay carries frames to the document is internal to the desktop lane. |
| Mobile | One app-owned local origin; `/s/<connectionId>/…` relayed by the native gateway (Android and iOS). The origin literal is internal to the mobile lane. |
| `<connectionId>` | `ServerConnection.id`, issued by the runtime when the server is registered. A server never chooses its own routing key: the contract answer itself travels through the relay, a server that predates the contract endpoint has no `server.id` at all, and a self-declared key would let one server claim another's path. |

Rules for relays (Desktop main process, Mobile gateway):

1. No request leaves for a server before the runtime has confirmed and pinned that server's certificate fingerprint.
2. The document reaches only the app origin, with one named exception: **public read addresses**. `PUBLIC_READ_ADDRESSES` in `runtime/fleet-protocol/api/public-addresses.ts` (integration-owned) is a fixed list of public https URLs. A runtime opens each entry for `GET` by exact match and nothing else: a sub-path, a query string or another method is refused, and the request carries no cookie and no credential. The runtime's gate and its content security policy, and the server's `connect-src` for the web, all take their entries from that list; a native gateway that cannot import the file repeats the list and a test compares the two. The list has one entry today, `https://api.github.com/repos/sbluemin/fleet-harness` (the star count in the top band). Adding an entry is a contract revision. The screen calls these addresses directly and treats a failure as "no value". A runtime may open fewer entries than the list, never more: Mobile, whose fixed `compact` layout never issues the request, keeps its document's `connect-src` at the app origin alone.
3. A relay accepts only connection ids the runtime issued and contract paths. It never relays to an arbitrary address and never falls back to a default server.
4. The home server is reached through the same relay; the main process authenticates with its management proof.
5. The screen opens at most two `events()` streams per connection and keeps the streams of every attached connection open, so N servers mean up to 2N streams. The runtime makes sure that number is never stopped by the origin's connection limit: an Android WebView allows six HTTP/1.1 connections to one origin, and at six open SSE streams every other fetch stalled in measurement. On Desktop the document side of the relay has no per-origin limit (measured on Windows and macOS). The Desktop relay opens at most 12 sockets per server (one agent per connection, `RELAY_MAX_SOCKETS_PER_SERVER`). Event streams hold a socket each; with the screen's two streams per server, ten remain for requests, and a request beyond the twelve waits in that server's agent queue instead of failing. The screen sets no per-server request budget. Its request gate (`fleet-screen` `core/client/src/runtime/request-gate.ts`) queues only `GET` and `HEAD` to servers not in view: none while the server in view paints its first screen, then at most two at once over all servers, and none started while the requests in flight, to the server in view and these together, number five. Requests to the server in view and every request that is not `GET` or `HEAD` go out at once and are left to the runtime's connection pool: six sockets per origin in a browser and on Mobile, twelve per server on the Desktop relay. That open streams do not hold back requests over this relay is measured in a unit test (four servers, two streams each, six concurrent requests per server, over loopback HTTP and over pinned HTTPS); the real-app numbers come from the desktop lane's multi-server measurement. The relay closes the upstream of every stream the document closed.
6. **A relayed answer never acts as the app.** The app document and the relay paths (`/s/<connectionId>/…`, and any control path a runtime adds at the app origin) share one origin, so a server's answer used as a page, frame, script, worker, style, object or form target would act with the app's rights: other connections' relays and the app bridge. A relay keeps relayed answers to what the screen fetches (data, images, media, event streams, downloads), with the layers its runtime has: the kind of request as the browser reports it (resource type or Fetch metadata), its navigation hooks, and the document's policy.
   - The relay refuses a request on its relay paths that the browser marks as a navigation or as a document, frame, object or embed load. A load of code (script, worker, style, font) from a relay path is refused there as well where the runtime can tell it, and the document's policy holds it in any case.
   - One exception is a download. A `GET` that the browser marks as a navigation with an empty destination (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: empty`: what `<a download>` sends) may be answered, and that answer is forced to `Content-Disposition: attachment`, keeping the server's file name, besides the sandbox and `nosniff` below, so it is saved and never shown. A runtime that does not save downloads (Mobile today; canary had no way to save one there either) refuses it like any other navigation. A runtime whose requests carry no Fetch metadata (Desktop's app scheme) tells a download apart by the `download=1` query of a `GET` and forces the same headers; the screen keeps that query on its download paths ([section 6.1](#61-server-connection), `mediaUrl`).
   - Every relayed answer except a WebSocket upgrade, the relay's own error answers included, carries a `Content-Security-Policy` with `sandbox` that the server cannot relax, and `X-Content-Type-Options: nosniff`. Headers from the server that would widen this are removed.
   - The app document's policy names only the app's own static paths as sources of script, worker, style and font, never a relay path (a runtime may allow none for a kind), and allows no frame, object, form target or base change outside the app document's paths.
   - The main frame loads only the app document's paths, and the app bridge answers only that main frame at the app's exact origin.
   - A request whose kind the browser does not report (Electron's app-scheme requests, a WebSocket upgrade on Android) passes the kind check and is held by the document's policy and the sandbox.

A lane that needs a different value requests a revision; the server-side half of any admission change belongs to the core lane.

### 7.1 Remote attach: credentials, flow and signals

What a relay (Desktop main process, Mobile gateway) and a server say to each other. Requested by the core lane from the server code at the base commit and the released old apps (Desktop 0.49.2, Mobile 0.10.0).

**Who decides.** The client side of this section and of [section 7.2](#72-sockets-tickets-fields-and-refusals) has one implementation: the shared connection in `fleet-screen` (`@fleet-console/screen/connection`, screen-web lane). It runs in the document of every runtime — browser tab, Desktop renderer, Mobile web view — and it alone decides a connection's status and when to attach again. A relay holds the credentials and does what it is asked: it sends the join and hands back only which kind of answer came (joined and the access level, pairing needed, ended and the reason, unreachable and the retry delay), carries requests and frames, and enforces `closed`. Every join request names its cause (`JoinCause`: `"open"` when the connection is being opened, at creation or after pairing again; `"session-lost"` when the connection attaches again by itself; `"reopen"` when the person reopened a closed connection). While a connection is closed the relay sends only a `"reopen"` join to the server. The relay stores `closed` when the connection reports it, so that it holds across an app restart; what lifts it is the success of a `"reopen"` join, which the relay sees itself. No cookie, ticket, fingerprint, socket address or server origin crosses to the document. A runtime plugs in through the transport type in `runtime/fleet-screen/connection/transport.ts`; its members may still change while the desktop and mobile lanes fit it, this division does not. "The connection" below means the shared connection.

**Credentials.** Names and form stay as they are today.

- Session credential: cookie `fleet_console_session_<port>`. Pairing credential: cookie `fleet_console_pairing_<port>`, renewed on every join. `<port>` is the endpoint port of the access link. The values are opaque.
- A relay keeps both cookies in its own store, sends them as a `Cookie` header on requests to the server, and stores what the server sends in `Set-Cookie`. Neither direction reaches the document.
- No new header credential (Bearer or other) is introduced for remote attach.

**Join.** `POST /api/v1/join` with body `{ "token"?: string, "device"?: string }`, admitted without a session. `Origin` is absent or equals the server listener's origin.

- The first pairing carries the access link's `token`. Attaching again carries no `token`, only the pairing cookie.
- Success is **`200` with body `{ "access": "full" | "monitoring" }`** and `Set-Cookie` for the session cookie and the renewed pairing cookie. (Before this contract it was `204` with no body; the released old apps accept any 2xx and ignore the body.)
- Failures:

  | Status | Body | Meaning |
  |---|---|---|
  | 401 | `{"error":"unauthorized"}` | The credential is not accepted. When the request carried no `token`, a `Set-Cookie` that clears the pairing cookie comes with it. |
  | 403 | `{"error":"forbidden"}` | `Origin` is not this listener's. |
  | 403 | `{"error":"host_mismatch"}` | The request's `Host` is not this listener's: the address the server publishes has changed, and a new link carries the new one. |
  | 409 | `{"error":"paired_device_limit"}` | The server remembers as many devices as it can. |
  | 429 | `{"error":"too_many_attempts"}` with `Retry-After` | Attempt budget. |
  | 503 | `{"error":"busy"}` with `Retry-After` | Not now. |
  | 503 | `{"error":"console_starting"}` or `{"error":"archive_recovery_required"}`, no `Retry-After` | The server is not ready. |

- A device that joins with a new `token` while holding a valid pairing cookie has its old pairing and that pairing's session replaced by the new one. The device list never shows one device twice. This is the server half of "pairing again" in [section 6.1](#61-server-connection).
- A join without `token` that carries a live session of the same pairing, at the pairing's level, is answered with that same session (the same session cookie value). Attaching again replaces nothing, so what belongs to the session stays: an old Desktop shell's publication with its remote-control capability ([section 9](#9-old-app-compatibility)) and the streams opened on the session. A join without `token` and without a live session (the app or browser restarted, idle expiry, server restart) opens a new session that silently replaces this device's old one.

**Access level.** The relay reports the level from the join success body and the connection shows it as `ServerConnection.access`. The level is fixed when the pairing is made; changing it means pairing again. The home server has no join; the runtime sets `full`.

**Opening a connection.** In this order: TLS against the pinned fingerprint; `POST /api/v1/join` (attach again, cause `"open"`); `GET /api/v1/contract`. After the person pairs again, the same connection — same `id` — goes back to `connecting` and opens in this order as if it had just been created. A `404` on the last makes the connection `incompatible` ([section 5](#5-api-contract-version)). `GET /api/v1/status`, which old apps use as a readiness check, stays served under [section 9](#9-old-app-compatibility); a new relay does not use it.

**Signals.** A request without a session is answered `401 {"error":"unauthorized"}`, with `"reason"` only when there is one.

| The server answers | What happened | What the connection does (through the relay) | Connection status |
|---|---|---|---|
| 401, no `reason` | Idle expiry, server restart, or this device's own newer session silently replacing this one | Joins again **once** and, on success, carries on with the original request. A 401 right after that join is not answered with another join. | Not shown to the person when the join succeeds; `reconnecting` when the 401 repeats |
| 401, `"reason":"reclaimed"` | The server's owner ended this session with "disconnect" in Settings | Does not attach again by itself, not even after an app restart. Joins again when the screen calls `reopen()`. A 401 that carries a `reason` is treated as `closed` whatever the value: a 1.0 server sends only `reclaimed`, and any `reason` means "the owner's side ended this attachment; do not attach again by yourself". | `closed` |
| 401 to a join without `token` | The pairing was revoked, or the server does not know this device | **Pairing is needed again.** The way out is `manage.add` ([section 6.1](#61-server-connection)). | `unauthorized` |
| A certificate that does not match the pinned fingerprint | The server's certificate was replaced | **Pairing is needed again.** No request is sent. | `unauthorized` |
| 403 to a join (`forbidden`, `host_mismatch`) | The address this pairing was made for is no longer the server's | **Pairing is needed again.** | `unauthorized` |
| 429 or 503 to a join | Temporary refusal | Tries again after `Retry-After`, or at its own interval when there is none. This is not a re-pairing case. | `reconnecting` |
| 403 `{"error":"monitoring_read_only"}` to a write | A live `monitoring` session tried to write | Passes the answer on. Does not join again. | Unchanged |

- Idle expiry closes that session's open transports and nothing more. While the pairing is alive the connection attaches again by itself, as in the first row.
- **Only HTTP answers decide connection status.** The connection does not change its status on the SSE event `control:reclaimed`, and a relay does not either. A server writes that event when a pairing is revoked as well as when a session is disconnected, so it cannot tell `unauthorized` from `closed`; the HTTP answers above can. The event stays for old apps ([section 9](#9-old-app-compatibility)).
- **How a socket ends.** When a session ends the server drops its terminal and chat sockets without a close frame; the client sees code 1006. After a drop the connection learns the reason from an HTTP request, by the table above.
- **The reason check is one request.** After a transport (SSE or socket) drops, the request that learns the reason is a single `GET /api/v1/contract`: `200` means reopen only the transport that dropped, `401` is read by the table above, `404` makes the connection `incompatible`. It is not used for periodic polling — every request that carries a session pushes that session's idle clock.
- **Liveness on event streams.** Every SSE stream the screen reads — `/api/v1/objectives/events`, `/api/v1/agent/events` and any added later — sends `event: heartbeat` with `data: {}` every 30 seconds. A comment frame is not a liveness signal: it does not reach an `EventSource` listener, so a client cannot see it. The streams a Desktop shell reads, `/api/v1/desktop/**` and `/api/v1/browser/viewer/chrome/events`, keep their signals as they are ([section 9](#9-old-app-compatibility)).
- A 1.0 server no longer sends `"reason":"superseded"`: another device attaching pushes nobody out.

**Home server and sockets.** HTTP and SSE that the Desktop relay sends to the home server carry the home listener's origin as `Origin`; the server's loopback admission is unchanged. Terminal and chat sockets are opened by the relay, never by the document, and carry the target listener's own origin as `Origin` like the relay's HTTP requests; the server's socket Origin gate is not widened for any app origin. The management proof (the lock file's token as `Authorization: Bearer`) is used, as today, only on management paths.

### 7.2 Sockets: tickets, fields and refusals

`socket(kind, fields)` becomes one ticket request and one socket. `fields` is the body of that kind's ticket request. Both kinds open `GET /api/v1/terminal/ws?ticket=<value>`; a ticket is good once, within ten seconds. A relay carries frames and does not interpret them.

| Kind | Ticket request | `fields` | Success answer |
|---|---|---|---|
| `terminal` | `POST /api/v1/standalone-cli/ticket` | `cli?` (today only `"claude"`, the default); `commodoreId?`, `theaterId?` (where to start the CLI; unused when it is already alive); `colorScheme?` (`"light"` or `"dark"`); `role?` (only `"viewer"` means anything) | `{ticket, ttlMs, role, generation?, cli, commodoreId, theaterId}`. The last three say where the CLI really is and may differ from the request. |
| `chat` | `POST /api/v1/agent/ticket` | `objectiveId` (the relay adds `channel: "chat"`) | `{ticket, ttlMs, role: "control"}` |

- `role` in the answer is the kind of socket, not who holds the input right: `viewer` is read-only for its whole life and is given only when asked for; `control` may type. A 1.0 server gives the kind that was asked for.
- `generation` is new in 1.0, on terminal tickets only: a number that starts at the server's start time in milliseconds and grows by one for each PTY. It is present when the ticket attaches to a PTY that is already alive, so a screen that attaches again can tell a replay of the same PTY from a new one.

Refusals of the ticket request, as `{"error": …}`:

| Kind | Status | `error` | Meaning |
|---|---|---|---|
| terminal | 400 | `invalid_cli` | Unknown `cli` value |
| terminal | 409 | `theater_required` | No CLI yet and no place given to start one |
| terminal | 404 | `theater_not_found` | That place does not exist |
| chat | 400, 404 | `terminal_session_not_found` | `objectiveId` missing, not a string, or unknown |
| chat | 409 | `objectiveRecord_busy` | That record is in transition |
| chat | 409 | `chat_not_active` | That conversation is not open as chat |
| chat | 404 | `unavailable` | The working folder cannot be confirmed |
| both | 403 | `monitoring_read_only` | A ticket request is a write; a `monitoring` session cannot open either socket |
| both | 401 | `unauthorized` | Handled by the connection as in section 7.1, not passed to the screen as a refusal |
| both | 503 | `console_starting`, `archive_recovery_required` | The server is not ready; the connection treats it as unreachable |

After the ticket: a refused upgrade is a dropped connection with no answer. Once open, the server closes with `1013 terminal_unavailable` or `1013 chat_unavailable` (nothing to attach to), `4001 terminal_closed` (the PTY ended, or the session went away while the socket was being attached), `1008 terminal_buffer_overflow` (a `control` terminal socket sent more than 64 frames or more than 64 KiB while the server was still attaching it, that is while the session started and its replay was sent: the server discards the frames it had kept for that socket and closes it; the session is unaffected, and the client may reconnect) or `4003 session_ended` (chat). A socket whose session ended drops without a close frame, as section 7.1 says.

## 8. Concurrent access rules

Fixed (Commodore decision, 2026-12-02, carrying D2 of objective `deca1451`). The core lane owns the server side, screen-web the screens.

- Different devices attach at the same time. One device holds one session; its new session silently replaces its old one, and a join that carries its live session keeps that session ([section 7.1](#71-remote-attach-credentials-flow-and-signals)).
- Each terminal has **one input right**. Pressing a key or "take input" on another screen moves it there; the rest watch. The terminal grid follows the screen holding the input right; watchers render that grid scaled or letterboxed and show where the input right is.
- The input right moves **inside the socket, without closing it**. Text frames on a terminal socket, new in 1.0:

  | Direction | Frame | Meaning |
  |---|---|---|
  | server → screen | `{"type":"input","held":boolean}` | Whether this socket holds the input right. Sent once after `replay_end` on every attach, then on every change. Always `false` on a `viewer` socket. |
  | server → screen | `{"type":"grid","cols":number,"rows":number}` | The PTY grid now. Sent once after `replay_end`, then on every change. |
  | screen → server | `{"type":"take_input"}` | The only thing that moves the input right. `control` sockets only. |
  | screen → server | input bytes (binary frames, as today) | Delivered to the PTY only from the socket holding the input right. From any other socket the server drops them; they never move the right. |
  | screen → server | `{"type":"resize","cols":…,"rows":…}`, `flow`, `ack` (as today) | Honoured only from the socket holding the input right; dropped from any other. A screen sends its size when it receives `held: true`. |

  Input bytes cannot move the right because a terminal emulator sends the person's keystrokes and its own answers (cursor-position and device-attribute replies, focus and mouse reports) down the same channel: a watching screen would take the right merely by answering a TUI's query. So the screen does the telling apart. When the person really presses a key or pastes, the screen sends `take_input` first and then that input. While it does not hold the right it sends none of the terminal's own answers. The server handles the frames of one socket in the order they arrive and finishes moving the input right before it reads the next frame, so input bytes that follow `take_input` on the same socket are delivered to the PTY. The screen does not wait for `held: true` before it sends them. "Pressing a key on another screen moves it there" stays true for the person.

  Attaching does not take the input right; a `control` socket that attaches while nobody holds it does. When the holder's socket drops, the right is free until a `control` socket sends `take_input`. The server-to-screen frames `replay_state` and `replay_end` are unchanged.
- A 1.0 server no longer sends `4002 terminal_control_changed` or `4000 terminal_replaced`, and no longer demotes the local screen's terminal while a remote `full` session exists.
- Chat sends stay open to every `full` session. The local screen is never curtained. `monitoring` stays read-only.
- Unpairing, certificate rotation, idle expiry and restart still close that credential's open transports at once. Idle expiry only closes them: while the pairing is alive the shared connection attaches again by itself ([section 7.1](#71-remote-attach-credentials-flow-and-signals)). The Settings "disconnect" action stays.
- Removed **from the new screen and the new shells** (what a server still answers for old shells is governed by [section 9](#9-old-app-compatibility), which wins where the two meet — `/api/v1/console-roster`, for instance, stays served while old Desktop and old Mobile apps call it): the single remote session and the `superseded` end reason; the console-wide control holder, the curtain, reclaiming control and the `reclaimed` end reason that reclaiming control produced (the `reclaimed` that the Settings "disconnect" action sends stays, with the meaning section 7.1 gives it); confining the window to one Console document as the way a server is chosen; the roster and sidebar relays and their pairing-only admission exception.
- Kept: pairing by single-use access link; certificate fingerprint confirmation; the join failure budget; sensitive-data boundaries (provider session identities, raw transcripts and real paths stay out of screen DTOs).
- Fleet Browser and Computer Use person/agent control is unchanged.

## 9. Old app compatibility

A packaged Desktop installs a newer Console release on every boot, while the shell itself updates only when the person presses the button. So **every Desktop user runs "old shell + new core" for a while**, and an old Mobile app meets a new server the same way.

### Kept exactly

| Surface | Owner |
|---|---|
| Published name `@dotobokuri/fleet-console`; release assets `fleet-console.tgz`, `fleet-console-release.json` | core (packaging), integration (release scripts in CI) |
| Bins `fleet`, `fleet-console`; `dist/cli.mjs serve` | core |
| Exports `./desktop-protocol`, `./access-protocol`, `./cli`, with the exact export sets `verify-desktop-protocol-compatibility.mjs` pins | core |
| `/console/` address serving a working document | core serves, screen-web builds |
| Data directory `~/.fleet/console`, readable by the new core without a manual step | core |
| A bundle the old shells' own Node can run: every Desktop from 0.1.0 to 0.49.2 embeds Node 22.23.1 on every platform, so the published `engines.node` stays satisfiable by 22.23.1 (today `>=20.19.0`, build target `node20`); raising it past 22.23.1 makes old shells reject the bundle. A check pins this. | core (packaging), integration (the check) |

### Old shell meets new core

The document a new core serves at `/console/` is the `fleet-web` build. When that document finds itself inside an old Desktop shell or an old Mobile app, it uses a **legacy slot implementation** from `fleet-web/src/compat/`:

- `fleet-web/src/compat/desktop-legacy/`: slot implementations that speak the old shell's seams — the `desktop-surface` navigation signals and shell state published through the server. Its popup layer is an element in the same document with a no-op `hold()`: since Desktop 0.33.0 the window is split into a Console view and a browser column side by side, nothing in a released shell reads the `data-covers-native-view` marker any more (no match in v1.324.0 or on `canary`), and a popup stays inside the Console view as it does today. No marker handling is added for shells older than 0.33.0.
- `fleet-web/src/compat/mobile-legacy/`: the same for the old Mobile app's gateway and staged switch.
- Detecting the old shell happens in the `fleet-web` entry (an entry may detect; the shared screen may not).

**Who the four points below are for:** Desktop 0.33.0 through 0.49.2 and the Mobile generations that match them. For anything older (shells back to 0.16.0 may still be in the field) the target is only booting to the main screen and the shell or app update prompt. Old Mobile apps 0.2.0 through 0.10.0 have no in-app update prompt of their own and send the fixed User-Agent `FleetMobile/0.1.0`, so for a Mobile app older than the floor the update prompt is a static banner drawn by the `compat/mobile-legacy` document. The app's version global exists from 0.4.0 on; when it is absent the document treats the app as the generation before that.

What must work for a person on an old shell with a new core:

1. Boot to the main screen of the home server, chat, terminal, objectives, settings.
2. Fleet Browser working as it did before the transition: popups stay inside the Console view and the browser column sits beside it.
3. **The shell-update prompt and install**, so the person can leave the old shell.
4. Remote Console: attaching through the old shell's existing flow keeps working, or fails with a message that says to update the app. It never fails silently.

What may be missing on an old shell: popups crossing page views, several servers at once and seamless switching, anything that needs the new slots.

The core keeps the server endpoints an old shell calls until the compatibility folders are retired. The inventory was measured by the desktop lane from the released shell (`v1.324.0`, Desktop 0.49.2) and is kept in that lane's evidence as `surveys/old-shell-signals.md`; the whole list matches Desktop 0.42.0 through 0.49.2 (the eight calls only earlier shells made are already gone from `canary` and are not brought back), and the boot path and the shell-update way out are the same back to 0.13.0. What it comes down to:

- **Boot:** the lock file an old shell reads (`console.lock` with `owner.kind: "desktop"` and protocol version 1), `GET /api/v1/health` (fallback `GET /health`) with the lock token, and `GET /console/` returning a document that finishes loading.
- **Entry cover:** the document sets `data-fleet-console-ready` on `<html>` and shows a `[data-fleet-brand-mark]` element once fonts have loaded; without them the old shell waits two seconds before lifting its cover. This is the legacy web implementation's use of `shell.signalReady`.
- **Before the document loads:** `GET /api/v1/desktop/theme`, `/desktop/update`, `/desktop/shell-update/command`, `/desktop/window/command` and `/desktop/browser` answer at once, never with silence, which costs the old shell a second each. All five stay supported (see Status and Fleet Browser below); none is answered with 404.
- **Main screen and browser:** `PUT` and `GET /api/v1/desktop/shell` and the `desktop:shell` event on `/api/v1/objectives/events`. An old shell attached to a remote publishes when it arrives there, on the session it joined with; the document it then loads from that remote's `/console/` joins again when it opens, and that join keeps the session ([section 7.1](#71-remote-attach-credentials-flow-and-signals)), so the remote-control capability stays and `GET /api/v1/browser` keeps answering `surfaceMode: "remote"`. `PUT /api/v1/desktop/shell` is not used by old shells alone: the new Desktop shell publishes on it too, on every remote it attaches to at `full`, with the `browser-remote-control` capability for that session (a `monitoring` session is answered `403` and the shell does not retry). It stays when the compatibility folders are retired.
- **Shell update, the way out of the old shell:** `PUT` and `GET /api/v1/desktop/shell-update`, the `desktop:shell-update` event, `POST` and `GET /api/v1/desktop/shell-update/command` and its `/events` stream.
- **Switching hosts:** `POST /api/v1/desktop/window/command` with `console-ready` and the `desktop:window-command` event.
- **Stop and restart:** `POST /api/v1/lifecycle/stop` with the lock token, answered `202`; the `stopRequest` and `lifecycleWire` fields of the health answer; `POST /api/v1/updates/apply` answering `202 {"status":"delegated"}` to a managed Console, with `GET /api/v1/desktop/update` and its `desktop:update` events carrying the request to the shell.
- **Fleet Browser:** the engine relay between shell and server (`GET /api/v1/desktop/browser` and its `desktop:browser` events, `POST /api/v1/desktop/browser/relay`, `POST /api/v1/desktop/browser/frame`, the `x-fleet-browser-view` header on the event stream); the surface state the old screen and shell exchange (`browser:state` with its `surface` field, `POST /api/v1/browser/objectives/:id/surface`, `POST /api/v1/browser/attach` and the `browser:attach` event, the `toggle-browser-viewer` and `select-browser-space` window commands); the chrome's REST calls; the remote viewer (`GET /api/v1/browser`, `browser:availability`, `POST /api/v1/browser/shortcuts`); and the Computer Use relay. Section 6.4 rule 6 keeps all of this out of the new screen and runtimes.
- **Remote attach and roster:** `GET`, `POST`, `PATCH` and `DELETE /api/v1/remote-hosts` and `POST /api/v1/remote-hosts/:id/probes`; `GET /api/v1/local-consoles`; `POST /api/v1/desktop/handoff`; `POST /api/v1/join` with the answers of section 7.1 (an old shell reads only that it is 2xx); `GET /api/v1/console-roster`; `GET` and `POST /api/v1/desktop/unified-sidebar`; the eighteen `/api/v1/console-sidebar/<operation>` relays with their pairing-only admission exception; `POST /api/v1/commodore/create` and `PUT /api/v1/avatars` as the shell calls them.
- **Status:** `GET /api/v1/status` with `name`, `version`, `updateAvailable`, `latestVersion` and `shellUpdateRequired`; `GET /api/v1/desktop/theme` with its events and `PUT /api/v1/desktop/theme/overlay`.

The path-by-path list — who calls each, which fields the shell reads, and what the person loses without it — is section 7 of the core lane's `measure/old-shell-requirements.md`.

**When this goes away.** The sidebar relays and the roster read exist only for compatibility (`PUT /api/v1/desktop/shell` does not: the new shell uses it, see above). They are removed when the compatibility folders are retired, which is the same decision as no longer accepting Desktop 0.49.2 and earlier and Mobile 0.10.0 and earlier.

A new shell that meets an old core (a remote server not yet updated) sees 404 on the contract endpoint and reports that one connection as `incompatible` ([section 5](#5-api-contract-version)).

## 10. Branches and hand-over

- **Integration branch:** `feat/arch-transition`, worktree `.fleet/worktrees/arch-transition`. Only the integration Commander commits to it. It is the pull request's head.
- **Lane branches:** `arch/core`, `arch/screen-web`, `arch/desktop`, `arch/mobile`, each branched from the integration branch. They are local branches of the one shared repository.
- **Handing over:** a lane brings its branch up to the integration head (merge or rebase, its choice), runs its own checks, and moves `arch/<lane>-ready` to that commit. It may do so as often as it likes; small and frequent is preferred.
- **Intake:** integration merges `arch/<lane>-ready` into the integration branch with a merge commit as soon as it moves. There is no queue and no turn: a `-ready` that was current when it was moved is taken even if another lane landed in between. A lane is never asked to redo a hand-over because someone else got in first.
- **What intake checks:** the changed paths against [section 4](#4-ownership), and this contract's rules. A change outside the lane's paths is not merged; integration reports it through the Commodore. Whole-workspace build, typecheck, tests and the boundary check run on the merged commit afterwards and do not hold the merge; a break is fixed forward by whoever owns the broken path. Integration reverts a merge only when it blocks other lanes and cannot be fixed quickly.
- **Never rewritten:** integration does not rebase or force-move the integration branch. Lane commits keep their hashes once merged.

### Bringing in `canary`

`canary` keeps moving while the lanes work. Integration brings it in by **merging `origin/canary` into the integration branch**, not by rebasing.

1. Integration merges `origin/canary`. Edits `canary` made to files at their old paths follow the renames. Files `canary` added under an old path are moved to their new place in the same merge, per the move map.
2. Conflicts in integration-owned paths are resolved by integration. A conflict in a lane's path is resolved by integration when it is mechanical; otherwise integration keeps the lane's side, lists the `canary` change that was not carried, and sends it to that lane through the Commodore.
3. The verifier runs the point check on the merged commit.
4. Integration announces the new head through the Commodore.
5. **Each lane follows at its next convenient point and at the latest before its next `-ready`:** `git merge feat/arch-transition` (or `git rebase feat/arch-transition`; commits already merged into the integration branch are ancestors and are not replayed). A lane resolves conflicts in its own paths; a conflict in a path it does not own means it edited outside its paths.
6. A lane working from a measurement or reproduction on an older integration head is not interrupted; step 5 binds only at hand-over.

Integration does this at least once mid-way and once after the last lane's final hand-over. The repository allows only squash merges, so the pull request lands on `canary` as one commit.

## 11. Verification environments

| Lane | Environment it owns |
|---|---|
| core | The Ubuntu VM and the `core-test` clones of the macOS 27 and Windows 11 VMs |
| desktop | The screen sessions of the `desktop-test` clones of the macOS 27 and Windows 11 VMs |
| mobile | Android emulator and iOS simulator, on this host |
| screen-web | Browsers on this host |
| integration | Whole-workspace build, typecheck, tests, boundary check and packaging in worktrees on this host; CI |

No lane uses or starts the original "macOS 27" and "Windows 11" VMs; measurements run only in clones. A clone gets at most 12 GB of memory, is shut down when not in use, and is deleted when its lane is done. Isolated runs on this host are allowed to every lane. The real Fleet Desktop and Console on this Mac and their data, and the Fleet Console installed in a VM that the person uses remotely, are never touched. Credential files and their contents never enter a commit, evidence file or record.

After the final commit is announced, each lane runs its real-app measurement on that commit in its own environment and returns the result through the Commodore.

## Changing this contract

- **Request:** a consultation to the Commodore naming the section, the proposed text or TypeScript, the reason, and which lanes it touches.
- **Answer:** a commit on the integration branch that edits this document and adds a line to the revision log; the Commodore relays the commit hash.
- **By notice only:** adding an optional member to a slot, a new capability string, or a new API path within the current major. The lane lands it and reports it at hand-over; integration records it here.
- **Needs a revision first:** removing or changing a member, changing a rule in sections 3, 4, 6.3, 6.4 or 9, or changing a literal in section 7.

## Rules this transition rewrites

| Rule on `canary` today | Becomes |
|---|---|
| Console serves its own web build and is the sole published host of the web product | The web build belongs to `fleet-web`; Desktop and Mobile carry their own bundle of the shared screen. `@dotobokuri/fleet-console` stays the only published package and packs core and web. |
| Dependencies flow Console composition → features → foundation inside one package | The five import rules of section 3 across packages; the feature and foundation layering still holds inside each package. |
| Desktop is a shell over the Console public protocol and hands its window to `/console/` | Desktop loads its own bundled screen from the app origin; it still reaches core only through the protocol. |
| Desktop adds no HTTP server | Unchanged, with one stated exception: the app-scheme relay, limited to connection ids the runtime issued and contract paths. |
| Desktop documents get no preload and no raw IPC | Only the Desktop's own app-scheme document gets one `contextBridge` bridge: a fixed action list, every call checked for sender frame and origin, under a rate budget. Page views and documents served by a server get none. Sandbox, context isolation and "no Node in a document" are unchanged. |
| Do not add a catch-all contract package | Shared contracts live in `fleet-protocol` under per-feature directories; nothing feature-less is collected there. |
| The remote listener holds one session at a time | Section 8. |

## Appendix: where each section lives in the final code

Checked against `fa05e9bf9`, the final commit of the pull request. Every path and code name the sections give was looked up in that tree; the rows say where each section lives and what was brought to the code. **Fixed sentence** marks a sentence of this document that was changed to match the code in revision v0.55; no code was changed for this check.

| Section | Where it lives | Result |
|---|---|---|
| [2. Packages](#2-packages) | `runtime/` holds the eight directories of the two tables. `runtime/fleet-console` holds no source: `package.json`, `README.md`, `AGENTS.md`, `postinstall.mjs`, `verify-desktop-protocol-compatibility.mjs` and changelog fragments. Browser entry: `runtime/fleet-web/` `index.html`, `vite.config.ts`, `public/`, `openui-devtools-stub.ts`, `src/main.tsx`. Screen assembly: `runtime/fleet-screen/core/client/src/app/mount-screen.tsx` (`mountScreen`). | Matches. **Fixed sentence:** the entry module is `fleet-web/src/main.tsx`; it was written as `core/client/src/app/main.tsx` still in `fleet-screen`. **Fixed sentence:** the eleven test files that used both sides were split. The violation table is the starting count and stays as it was. |
| [3. Import rules](#3-import-rules) | `scripts/check-package-boundary.mjs` (R1–R6, the Desktop and Mobile side prefixes, declared exports), `scripts/package-boundary-allowlist.json` (`[]`), run on every pull request by `.github/workflows/core-boundary.yml`. Shared test data: `runtime/fleet-protocol/features/<feature>/shared/vectors/` and `…/shared/<area>/vectors/`. | Matches. **Fixed sentence:** the allow-list is empty in the final commit. `src/web/**` in `fleet-mobile` is a prefix the check keeps; no file is there now. |
| [4. Ownership](#4-ownership) | The lane directories as listed; pack scripts `scripts/pack-fleet-console-{manifest,release}.mjs` and `scripts/check-dist-{node-protocol,package-surface,published-externals}.mjs`. | Matches. |
| [5. API contract version](#5-api-contract-version) | `runtime/fleet-protocol/api/contract.ts` (`API_CONTRACT_MAJOR` 1, `API_CONTRACT_MINOR` 0, `API_CONTRACT_PATH`); answered in `runtime/fleet-core/core/host/bootstrap/server.ts`; read by `runtime/fleet-screen/connection/create-connection.ts` (`parseApiContractInfo`) and, before the screen loads, by `runtime/fleet-desktop/src/home-contract.ts`. | Matches. The packed build answers `{"contract":{"major":1,"minor":0},…,"capabilities":[]}`. |
| [6. Slots](#6-slots), 6.1–6.6 | Slot types in `runtime/fleet-screen/slots/index.ts` (`ScreenSlots`, `ServerConnection`, `ConnectionSlot`, `ServerAddResult`, `ServerManagement`, `ShellSlot`, `WindowControls`, `TitleBar`, `SystemBars`, `DevicePreferences`, `DeviceStorage`, `BackNavigation`, `ManagedConsoleControls`, `PopupLayerSlot`, `PageSlot`, `FontSlot`, `UpdateSlot`). Shared connection behaviour: `runtime/fleet-screen/connection/`. Implementations: `runtime/fleet-web/src/web-slots.ts` and `web-connection.ts`; `runtime/fleet-desktop/screen/slots/`; `runtime/fleet-mobile/web/` (`mobile-runtime.ts`, `mobile-transport.ts`, `server-runtime.ts`). Popup layer: `runtime/fleet-screen/foundation/ui/popup-layer.tsx` (`PopupPortal`). | Matches: every code name in these sections is in the final tree. The cover marker of 6.3 rule 6 is gone from `fleet-screen`; only the boundary test still names it, as forbidden. |
| [6.7 Theme tokens](#67-theme-tokens-for-runtime-owned-documents) | `@fleet-console/screen/theme.css`, exported as `./theme.css` → `runtime/fleet-screen/core/client/src/styles/theme.css`. | Matches. |
| [7. Transport](#7-transport-constants-shared-by-lanes) | Request gate: `runtime/fleet-screen/core/client/src/runtime/request-gate.ts`. Desktop relay: `runtime/fleet-desktop/src/connection-relay.ts` (`RELAY_MAX_SOCKETS_PER_SERVER` 12) and `app-scheme.ts`. Mobile gateways: `runtime/fleet-mobile/modules/fleet-console-view/android/src/main/java/com/dotobokuri/fleet/mobile/AppGateway.kt` and `GatewaySupport.kt` beside it, `runtime/fleet-mobile/modules/fleet-console-view/ios/Core/AppGateway.swift` and `GatewayPolicy.swift` beside it. | Matches; rule 5 was brought to the request gate in v0.54. |
| [7.1 Remote attach](#71-remote-attach-credentials-flow-and-signals) | `runtime/fleet-core/features/remote-access/host/pairing-routes.ts` and `auth.ts`; request admission in `server.ts`. | Matches; a join that carries its live session keeps it since v0.51. |
| [7.2 Sockets](#72-sockets-tickets-fields-and-refusals) | Ticket routes and the socket in `runtime/fleet-core/core/host/transport/runtime-context.ts`; terminal sessions in `runtime/fleet-core/features/execution/host/terminal/session-manager.ts`; the screen side in `runtime/fleet-screen/connection/ticketed-socket.ts`. | Matches. |
| [8. Concurrent access](#8-concurrent-access-rules) | `session-manager.ts`: one input right per terminal, moved only by a `take_input` frame inside the open socket. | Matches. |
| [9. Old app compatibility](#9-old-app-compatibility) | Compatibility folders `runtime/fleet-web/src/compat/desktop-legacy/` and `mobile-legacy/`; endpoints for old shells in `runtime/fleet-core/core/host/shell/desktop-contract.ts` and `server.ts`; the Node floor check `scripts/check-old-shell-node-floor.mjs`; the export sets `runtime/fleet-console/verify-desktop-protocol-compatibility.mjs`. | Matches. **Fixed sentences:** the folders are under `fleet-web/src/compat/`, not `fleet-web/compat/`. |
| 1, 10, 11 | Goals, branches and hand-over, verification environments. | No code location. |

## Revision log

| Rev | Date | Change |
|---|---|---|
| v0 | 2026-12-02 | First draft. |
| v0.1 | 2026-12-02 | Section 2: homes of the foundation packages and the three-way split of `features/<f>/shared` (path kept); `lifecycle` becomes a Node-only part of the protocol. R1 reworded to allow Node built-ins only in Node-only parts. Section 6.1: the screen draws the server list, switching and first-run state; `ServerManagement.scanAccessLink` added. Section 8: removal applies to the new screen and shells; section 9 governs what servers keep answering. Section 11: desktop measures in the macOS 27 and Windows 11 VMs. |
| v0.2 | 2026-12-02 | Section 11: VM measurements run only in clones (`core-test`, `desktop-test`), never in the original VMs; clone memory cap and clean-up. |
| v0.3 | 2026-12-02 | Sections 5 and 7: the relay path key is the runtime-issued `ServerConnection.id` (`/s/<connectionId>/`), not the server's self-declared `server.id`. |
| v0.4 | 2026-12-02 | Slot members requested by the mobile lane, all additive: `ServerConnection.access`, `ConnectionSlot.preferred`, `ServerManagement.rename`, re-pairing through `add` keeps the connection id; `ShellSlot.systemBars`, `preferences`, `storage`, and `surfaces` on `setAppearance`. |
| v0.5 | 2026-12-02 | Section 6.4 (desktop lane): the host holds the whole Fleet Browser surface including the runtime-drawn chrome; `viewport` is the page area; `attach` takes `PageSurface { connectionId, surfaceId }`; the split of duties between screen and runtime. Rules table: the single `contextBridge` bridge for the Desktop's own document. |
| v0.6 | 2026-12-02 | Section 2 rewritten to what the move did: the shared split with counts, `link` and `i18n` whole in the protocol, seven pure files moved to the protocol, the entry files, tests, and the first allow-list. Slot types and `api/contract.ts` landed. |
| v0.7 | 2026-12-02 | Section 7.1 added (core lane): remote-attach credentials, the join request and its `200 {access}` answer, the order of opening a connection, the session-end and re-pairing signals, one re-join per reason-less 401. Section 7: the socket Origin gate covers terminal and chat and matches `fleet-desktop://app` exactly. Section 6.1: where `access` comes from. Section 8: only the control-reclaim `reclaimed` is removed; idle expiry and re-attach. |
| v0.8 | 2026-12-02 | Section 6.1 (mobile lane): `ServerConnection.reopen()`, required of every runtime; `closed` is left only through it and survives app restarts; requests on a closed connection do not reach the server. Section 4: the order of changing the slot file before and after the baseline. |
| v0.9 | 2026-12-02 | Section 6.2 OPEN answered (screen-web lane): `shell.layout`, `shell.signalReady`, `window.titleBar` (`cutouts`, `setBackdropTransparent`), `preferences.systemScheme`, `managed.requestPermission`. Section 6.4: `setForwardedShortcuts` and `setCurrentSurface` (which surface a detached window and a reopened column follow). Section 6.1: `ServerConnection.detail`, display only. |
| v0.10 | 2026-12-02 | Desktop lane's two objections to v0.9. `TitleBar.setBand(height)`: the strip height is the screen's design value and flows screen to runtime; `cutouts.bandHeight` is what the runtime applied. `PageSlot.selectSpace(surface, spaceId)` replaces `setCurrentSurface`: a surface holds a server's spaces and `surfaceId` does not name one. |
| v0.11 | 2026-12-02 | Section 6.1: `ServerConnection.detail` never carries origin, host, port, address or fingerprint; the screen learns no address even as display text and distinguishes servers without `detail`. Follows the person's decision of 2026-11-28 recorded in `runtime/fleet-mobile/TRANSPORT_BLOCKERS.md`. |
| v0.12 | 2026-12-02 | Section 7: Desktop terminal and chat sockets are relayed by the main process and the document reaches only the app origin, so it never learns a server's host and port (desktop lane; the person's decision of 2026-11-28). The server's socket Origin gate is no longer widened. Section 6.1: optional `ServerConnection.mark` (mobile lane). |
| v0.13 | 2026-12-02 | Section 7.1 (core lane, four supplements): `403 monitoring_read_only` for a monitoring session's write, status unchanged; only HTTP answers decide connection status, not the SSE `control:reclaimed` event; join failures `403 host_mismatch` (403 means pair again) and `503` without `Retry-After`; sockets end without a close frame (1006) and the reason is read over HTTP. |
| v0.14 | 2026-12-02 | Section 7.1 (core lane): after a transport drops, the reason is read with one `GET /api/v1/contract`; it is not a polling endpoint. Sections 6.1 and 6.2 (desktop and mobile lanes): `shell.storage` may be capped and a `set` over the cap throws; per-server keys start with `c:<connectionId>:` and are removed on `manage.forget`. |
| v0.15 | 2026-12-02 | Screen-web request 03 in the shape the desktop lane gave it. Section 6.4: `presentation`, `focusWindow`, `onHostRequest`, `onAttachment`; detaching is the runtime's act and the screen answers host requests; open and column-or-window state is per device, not server state. Section 6.2: `managed.openAddManaged`, `openDetails`, `captureWindow`. |
| v0.16 | 2026-12-02 | Section 6.1: `ServerConnection.id` is at most 64 characters, so the longest per-server storage key fits a runtime's key cap. |
| v0.17 | 2026-12-02 | Section 6.7: `@fleet-console/screen/theme.css` is the one path by which a runtime document that does not mount the screen takes theme tokens, and what it may rely on. |
| v0.18 | 2026-12-02 | The OpenUI judgment engine becomes the leaf package `runtime/fleet-openui` (`@fleet-console/openui`), owned by core: section 2 (eight directories), rule R6, section 4. `openui-guide.ts` moves there from the protocol. The core → screen allow-list entries are gone. Commodore decision eb7ab650. |
| v0.19 | 2026-12-02 | Section 9 corrected by the desktop lane's measurement: since Desktop 0.33.0 nothing reads the cover marker, so the legacy popup layer does nothing special and popups stay inside the Console view. Sections 6.3 and 9 reworded; no handling for shells older than 0.33.0. |
| v0.20 | 2026-12-02 | Section 6: the ban on platform detection is a ban on telling runtimes apart; the device's keyboard conventions may be read in one module of `fleet-screen`. |
| v0.21 | 2026-12-02 | Section 6.3: `PopupLayerSlot.show()`, counted apart from `hold`, for popups that take pointer input only over their own elements and never take focus (screen-web request 04 B, shaped by desktop). Section 6.2: required `shell.setLocale(locale)` (screen-web request 05). Section 9: the compatibility floor — Desktop 0.33.0 to 0.49.2 and matching Mobile; older shells only boot and show the update prompt. |
| v0.22 | 2026-12-02 | Section 7, relay rule 5: at most two event streams per connection from the screen; the runtime keeps 2N streams clear of the origin's connection limit (mobile lane's measurement). |
| v0.23 | 2026-12-02 | Section 7.2 added (core lane): per-kind ticket fields, the terminal ticket's `generation`, refusal codes and socket close codes; relays do not interpret frames. Section 8: input-right frames inside the terminal socket; `4002`, `4000` and the global demotion are gone. Section 9: the OPEN inventory is closed with the desktop lane's survey of old-shell signals. |
| v0.24 | 2026-12-02 | Section 6.1 (screen-web request 04 A, with the answers of core, desktop and mobile): `socket()` resolves an `OpenedSocket { socket, grant }` and rejects with `SocketOpenError { kind, code }`; early frames are buffered; binary frames are `ArrayBuffer`. |
| v0.25 | 2026-12-02 | Section 9 inventory completed from the core lane's cross-check: Stop and restart, Fleet Browser, Remote attach and roster, and Status are added to the six groups; the five pre-load `desktop/*` snapshots stay supported instead of answering 404. |
| v0.26 | 2026-12-02 | Section 7 rule 5: where the connection limit sits on Desktop (upstream of the main process, six per server), from the desktop lane's measurement. Status line names the buildable baseline. |
| v0.27 | 2026-12-02 | Section 9: how an old Mobile app below the floor gets its update prompt (a static banner from `compat/mobile-legacy`), from the screen-web lane's measurement of Mobile 0.2.0 to 0.10.0. |
| v0.28 | 2026-12-02 | Section 9 (core lane's measurements): the bundle must stay runnable by the old shells' embedded Node 22.23.1, pinned by a check; the inventory matches Desktop 0.42.0 to 0.49.2, not 0.40.0; the condition for removing the sidebar relays and the roster read. |
| v0.29 | 2026-12-02 | Section 8 corrected (core lane): only `take_input` moves the input right; input bytes, `resize`, `flow` and `ack` from a socket without the right are dropped; the screen sends `take_input` before real keystrokes and withholds the terminal's own answers while it does not hold the right. |
| v0.30 | 2026-12-02 | Section 7 relay rule 2 gains the named exception for public read addresses (desktop measurement, Commodore decision): fixed list `PUBLIC_READ_ADDRESSES` in `runtime/fleet-protocol/api/public-addresses.ts`, exact-match `GET` without credentials, one entry. Section 8 states the server's ordering guarantee: frames of one socket are handled in arrival order, so input right after `take_input` reaches the PTY and the screen does not wait for `held: true`. Section 3 names the allow-list file of record (`scripts/package-boundary-allowlist.json`, 50 entries by lane) and the CI job that runs the check. |
| v0.31 | 2026-12-02 | Section 6.2 gains the required `ShellSlot.routeBase` (screen-web proposal, from a desktop question): the path prefix the runtime serves the document under, `"/console"` on the web and `""` on Desktop and Mobile, the screen's only source for its router base and history writes. Section 6 conventions: screen routes below `routeBase` never start with `/s/`, `/api/` or `/assets/`. The slot file follows in the screen-web lane's next hand-over. |
| v0.32 | 2026-12-03 | `ShellSlot.routeBase` values corrected by the mobile lane's measurement: `"/console"` on the web and on Mobile (its gateway keeps app control paths under `/app/` at the app origin), `""` on Desktop. Section 7 relay rule 2: a runtime may open fewer public read addresses than the list, never more. |
| v0.33 | 2026-12-03 | Section 3 states the folder split the check uses inside `fleet-desktop` (desktop lane): `screen/**` renderer, `bridge/**` shared Node-free types, the rest main process. The check script follows. |
| v0.34 | 2026-12-03 | Section 7.1 names who decides (Commodore decision `00432e23`; mobile proposal, desktop agreed): the shared connection in `fleet-screen` (`@fleet-console/screen/connection`) runs in every runtime's document and decides status and re-attach; a relay keeps credentials, sends the join it is asked for, reports only the kind of answer and enforces `closed`. The signal table's subject and section 8 follow. Section 2 lists the `connection` subpath under `fleet-screen`. Only the principle is fixed; the transport type may still change. |
| v0.35 | 2026-12-03 | Section 7.1 (desktop and mobile lanes, names from `runtime/fleet-screen/connection/transport.ts`): a 401 with any `reason` is `closed`; every join request carries its cause (`"session-lost"` or `"reopen"`), a relay sends only `"reopen"` joins while closed, stores `closed` when told and lifts it only on a successful `"reopen"` join. |
| v0.36 | 2026-12-03 | Section 7.1 (screen-web lane's transport type): a third join cause `"open"` for opening a connection, at creation and after pairing again, with the opening order unchanged; after pairing again the connection keeps its `id` and returns to `connecting`. |
| v0.37 | 2026-12-03 | Section 3 (screen-web lane): a test reading a fixed data JSON with `fs` is not an import; shared fixed data lives at `fleet-protocol/features/<feature>/shared/vectors/<topic>.json`, values only, never read by product code. |
| v0.38 | 2026-12-03 | Leaving `incompatible` (Commodore decision, screen-web proposal): section 5 lets an incompatible connection check once more on the runtime's `wake()` or the person's `reopen()` and open from the start when the answer changed, without polling; section 6.1 `reopen()` serves `closed` (attach again) and `incompatible` (check again), only from a person's action. `unauthorized` is still left only by pairing again. |
| v0.39 | 2026-12-03 | Section 3: a `vectors/` directory may sit beside the contract it exercises, one level below `shared/` (core lane's `execution/shared/conversation/vectors/`). |
| v0.40 | 2026-12-03 | Section 6.5 gains `FontSlot.deviceFonts` (Commodore decision, screen-web proposal): `granted`, `prompt`, `denied` or `unavailable`, known before `listDeviceFonts()` is called. Section 6.3 rule 5: the screen mirrors `data-theme`, `lang` and `data-view-mode` onto the popup layer document's `<html>`. The slot file follows in the screen-web lane's next hand-over. |
| v0.41 | 2026-12-03 | Section 7.1: named `heartbeat` events every 30 seconds on the SSE streams the screen reads (core lane, Commodore approved); shell streams unchanged. Section 6.1: an event stream object lives across `closed`, `unauthorized` and `incompatible` and is attached again by the connection, while sockets are closed and reopened by the consumer (screen-web lane). Section 6.2: `setAppearance` colours are sRGB hex `#rrggbb` or `#rrggbbaa`; a runtime keeps its last valid value for a colour that arrives in another form (mobile lane, Commodore decision). |
| v0.42 | 2026-12-03 | Section 6.3 rule 1 replaced (screen-web decision `dfd43182`, Commodore request): the screen draws its popups in the console area of its own document, which is the containing block and size reference of a popup; `popups.root` is only for a popup that cannot stay inside the console area, decided once when it opens; the runtime's own chrome popups are the runtime's. The opening sentence follows. Rules 2–5 and the slot's shape are unchanged. |
| v0.43 | 2026-12-03 | Section 7 (desktop lane request, answer `98661f83`): the Desktop relay reaches a remote server over per-connection Node TLS sockets pinned to its fingerprint, not Electron's `net` stack (in the Windows measurement Chromium's per-host certificate decision mixed ports and WSL servers), so it does not use the operating system's proxy settings; home and WSL servers are reached over loopback HTTP; remote sockets upgrade on the same pinned socket. Relay rule 5's Desktop sentence: at most 12 sockets per server, ten left for requests beside two streams, above the screen's budget of 6; the open-stream case over the Node relay is not yet measured. One sentence the desktop lane asked for (where the management proof is attached) waits for its code fix. |
| v0.44 | 2026-12-03 | Section 7 relay rule 5: the open-stream case over the Desktop Node relay is measured in a unit test (desktop `4933f3e39`: four servers with two SSE streams each, six concurrent requests per server, all 24 answered, over loopback HTTP and pinned HTTPS, macOS); the real-app numbers come from the desktop lane's multi-server measurement. |
| v0.45 | 2026-12-03 | Section 6.1 (Commodore decision B, screen-web decision `1b2df3c2`, text from `runtime/fleet-screen/slots/index.ts` at screen-web `93f91428b`): `ServerAddResult` names the result of adding a server, with twelve failure reasons and `retryAfterMs`; `ServerManagement.add` returns it; new `ServerManagement.onExternalAdd` reports additions the runtime started itself (an access link the operating system handed to the app), once per result, a success only after `connections.all` holds its id, the latest result kept until a listener attaches, no link, token, origin or fingerprint; null where the runtime never starts one. The screen treats `reason` as a code only and never shows it. The list of what a runtime draws itself is unchanged. |
| v0.46 | 2026-12-03 | Section 6.4 (screen-web proposal, desktop agreed, Commodore request): `PageSlot.closeWindow(surface)`, the pair of `focusWindow`: closes the detached window with the same result as its own close button (rule 5: `none`, then a `show` request); does nothing unless detached. Canary's screen close button also closed the detached window, and the slot had no way to do it; Mobile has no detached window. Section 7.2 close codes (screen-web draft, Commodore request; server facts from core `session-manager.ts`, `2a2b60501` and `62efc7d3e`): `1008 terminal_buffer_overflow` when a `control` terminal socket sends more than 64 frames or 64 KiB before the server finishes attaching it (the kept frames are discarded, the session is unaffected, the client may reconnect); `4001 terminal_closed` also when the session went away while the socket was being attached. |
| v0.47 | 2026-12-03 | Section 7 Desktop HTTP and SSE row (desktop lane request, hold lifted by the Commodore after reading desktop `3c09c9275`): the management proof goes only on the main process's own management calls, never on a relayed document request or a socket ticket request; the relay passes on only allow-listed standard request headers from the document and sets `Sec-Fetch-Site: same-origin` on what it relays. |
| v0.48 | 2026-12-03 | Section 2: the thirteen shared files only the screen reaches (core lane's list) moved from `fleet-protocol` to the same paths in `fleet-screen` in rename-only commit `abe0aa1e5`, with the imports rewritten in `374e4f31c`; `foundation/infra/src/http/client-ports.ts` stays in the protocol. The protocol drops `react`, `@types/react` and `@fleet-console/markdown`; the allow-list loses its seven protocol entries. |
| v0.49 | 2026-12-03 | Section 7 relay rule 6 (Commodore request; desktop `0c6adadc6`, answer `cd6e6716`; mobile hand-over 7 `db73bfa7f`, answer `334fa98b`): a relayed answer never acts as the app. Relays refuse navigations and document, frame, object and embed loads on relay paths (and code loads where the runtime can tell them); every relayed answer, the relay's own errors included, carries a `sandbox` CSP the server cannot relax and `nosniff`; the document policy keeps script, worker, style and font sources to the app's static paths and allows no frame, object, form target or base change; the main frame and the bridge stay at the app document's paths; a request whose kind is not reported is held by the policy and the sandbox. The header values and the layers are the runtime's own. |
| v0.50 | 2026-12-03 | Section 7 relay rule 6 (Commodore decision, from the screen-web audit of relayed addresses): a download is the one navigation a relay may answer, a `GET` with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: empty`, and the answer is forced to `Content-Disposition: attachment` (the server's file name kept) with the sandbox CSP and `nosniff`. A runtime that does not save downloads (Mobile today) refuses it; a runtime without Fetch metadata (Desktop's app scheme) decides by its own means and forces the same headers. Section 6.1 `mediaUrl` says the same. |
| v0.51 | 2026-12-03 | Section 7.1 (integration, from the macOS check of Desktop 0.49.2 against a new remote): a join without `token` that carries a live session of the same pairing at the pairing's level gets that same session back and replaces nothing; only a join without a live session opens a new session that replaces the device's old one. The new screen joins when a connection opens, and on a new remote that join replaced the session an old shell had published its remote-control capability on, so the remote browser fell to `viewer`. Sections 8 and 9 point to it. |
| v0.52 | 2026-12-03 | Commodore request, from the desktop lane's records. Section 9: `PUT /api/v1/desktop/shell` is not an old-shell-only surface; the new Desktop shell publishes on every remote it attaches to at `full`, so it stays when the compatibility folders are retired; the section 9 sentence from v0.51 says an old shell publishes when it arrives at a remote, not once. Section 6.1 `mediaUrl` and section 7 relay rule 6: Desktop's app scheme tells a download apart by the `download=1` query, and the screen keeps that query on its download paths. |
| v0.53 | 2026-12-03 | Section 3 (desktop hand-over 2): the old chrome documents under `runtime/fleet-desktop/src/chrome/doc/**` were deleted with the old chrome (`b71f962b7`), and the boundary check dropped their renderer prefix in the same commit; the clause that counted them as renderer until deletion is removed. |
| v0.54 | 2026-12-03 | Section 7 relay rule 5 (Commodore, facts from the screen-web commander, checked against the screen-web lane's `request-order.md` rules 1 and 3 and `request-gate.ts`): the screen has no per-server request budget of 6. Its request gate queues only `GET`/`HEAD` to servers not in view (none during the first paint of the server in view, then two at once over all servers, and none started while five requests are in flight); requests to the server in view and non-`GET` requests go straight to the runtime's connection pool (six sockets per origin in a browser and on Mobile, twelve per server on the Desktop relay, where an overflow waits in the agent queue). |
| v0.55 | 2026-12-03 | Final (mission 29). Every section was checked against the final commit `fa05e9bf9`; the new appendix lists where each section lives. Sentences brought to the code: the entry module is `fleet-web/src/main.tsx` (section 2), the eleven test files that used both sides were split (section 2), the allow-list is empty (section 3), the compatibility folders are under `fleet-web/src/compat/` (section 9). The status line says the document revision is not the API contract version (1.0). |
