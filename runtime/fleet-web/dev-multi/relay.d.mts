export interface LoopbackTarget {
  readonly host: string;
  readonly port: number;
  readonly authority: string;
  readonly origin: string;
}

export interface IsolatedRunSpec {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly labelFixed: boolean;
  readonly runDir: string;
  readonly autoCreated: boolean;
}

export interface IsolatedGuardOptions {
  readonly homeDir?: string;
  readonly tmpDir?: string;
  readonly repoRoot?: string;
}

export type HarnessAddCommand =
  | { readonly action: "spawn"; readonly label: string | null }
  | { readonly action: "reauth"; readonly id: string };

export interface MultiRelayServerOptions {
  readonly distDir?: string;
  readonly port?: number;
  readonly preferred?: string | null;
  readonly quiet?: boolean;
  readonly servers?: readonly {
    readonly id: string;
    readonly kind?: "home" | "remote";
    readonly label?: string;
    readonly labelFixed?: boolean;
    readonly target?: LoopbackTarget;
    readonly url?: string;
  }[];
  readonly onSpawnServer?: (input: { readonly id: string; readonly label: string }) => Promise<{
    readonly label?: string;
    readonly target?: LoopbackTarget;
    readonly url?: string;
  }>;
  readonly onForgetServer?: (id: string) => Promise<void> | void;
}

export interface MultiRelayServer {
  readonly url: string;
  readonly origin: string;
  readonly port: number;
  start(): Promise<string>;
  close(): Promise<void>;
}

export interface RelayRule6CheckOptions {
  readonly method?: string;
  readonly allowNavigateDownload?: boolean;
}

export interface RelayRule6CheckResult {
  readonly refused: boolean;
  readonly reason: "sec_fetch_mode_navigate" | "sec_fetch_dest_forbidden" | null;
  readonly forcedAttachment: boolean;
  readonly secFetchMode: string | null;
  readonly secFetchDest: string | null;
}

export function forceAttachmentContentDisposition(raw: string | readonly string[] | undefined): string;
export function inspectRelayRule6Request(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  options?: RelayRule6CheckOptions,
): RelayRule6CheckResult;
export function sanitizePathname(rawUrl: string): string;
export function assertIsolatedRunDir(dirPath: string, options?: IsolatedGuardOptions): string;
export function parseLoopbackTargetUrl(rawUrl: string): LoopbackTarget | null;
export function parseIsolatedRunSpec(spec: string, index?: number, guardOptions?: IsolatedGuardOptions): IsolatedRunSpec;
export function parseHarnessAddCommand(rawInput: string): HarnessAddCommand | null;
export function createMultiRelayServer(options?: MultiRelayServerOptions): MultiRelayServer;
