export interface LoopbackTarget {
  readonly host: string;
  readonly port: number;
  readonly authority: string;
  readonly origin: string;
}

export interface LoopbackServerSpec {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  readonly labelFixed: boolean;
  readonly target: LoopbackTarget;
}

export interface MultiRelayServerOptions {
  readonly distDir?: string;
  readonly port?: number;
  readonly preferred?: string | null;
  readonly quiet?: boolean;
  readonly servers?: readonly (LoopbackServerSpec | {
    readonly id: string;
    readonly kind?: "home" | "remote";
    readonly label?: string;
    readonly labelFixed?: boolean;
    readonly url: string;
  })[];
}

export interface MultiRelayServer {
  readonly url: string;
  readonly origin: string;
  readonly port: number;
  start(): Promise<string>;
  close(): Promise<void>;
}

export function sanitizePathname(rawUrl: string): string;
export function parseLoopbackTargetUrl(rawUrl: string): LoopbackTarget | null;
export function parseLoopbackServerSpec(spec: string, index?: number): LoopbackServerSpec;
export function parseLoopbackAccessLink(rawInput: string): { readonly target: LoopbackTarget; readonly label: string | null } | null;
export function createMultiRelayServer(options?: MultiRelayServerOptions): MultiRelayServer;
