import { requireNativeViewManager } from "expo-modules-core";
import { forwardRef, useImperativeHandle, useRef } from "react";
import type { ComponentType, RefAttributes } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

export interface FleetConsoleEvent {
  readonly type: "waiting" | "connecting" | "connected" | "error" | "insets" | "appearance" | "chrome" | "edge" | "consoles" | "switch-failed" | "colors" | "locale" | "scan-request";
  readonly code?: string;
  /** 표시할 Console 이름. 링크 파싱 오류에는 대상이 없으므로 생략한다. */
  readonly label?: string;
  /** Origin of the target the event is about; on an error this is the target that failed. */
  readonly origin?: string;
  readonly active?: boolean;
  /**
   * On "connecting": the page asked to switch to another paired console (bridge v1.6). The live console stays on
   * screen while the new one loads behind it, so no connecting screen is shown over it.
   */
  readonly seamless?: boolean;
  readonly retryAfterSeconds?: number;
  /** On "connected": the page came back after its web content process died, so whatever it held is gone. */
  readonly recovered?: boolean;
  /** Window chrome insets in dp (status bar, cutout, navigation), sent on "insets" events; the keyboard inset stays native. */
  readonly insetTop?: number;
  readonly insetRight?: number;
  readonly insetBottom?: number;
  readonly insetLeft?: number;
  /** On "appearance": the stored mode, after the page changed it or the system scheme moved. */
  readonly colorMode?: ColorMode;
  readonly fontScale?: FontScale;
  /** On "chrome": which mobile surface the page shows against the status bar and the gesture bar. */
  readonly top?: "bg" | "bg-deep" | "scrim";
  readonly bottom?: "bg" | "bg-deep" | "surface" | "scrim";
  /** On "edge": the committed page opted into drawing under the system bars. Cleared on the next document. */
  readonly on?: boolean;
  /** On "colors": document-provided surface colors (mobile-internal-spec §4.1). */
  readonly scheme?: "dark" | "light";
  readonly background?: string;
  readonly foreground?: string;
  readonly bg?: string;
  readonly bgDeep?: string;
  readonly surface?: string;
  readonly scrim?: string;
  /** On "locale": BCP 47 locale tag sent by document (mobile-internal-spec §4.1). */
  readonly locale?: string;
  /** On "scan-request": async QR scan request id from POST /app/v1/scan (mobile-internal-spec §4.3). */
  readonly request?: string;
  /*
   * "switch-failed" (bridge v1.6): a switch the page started could not reach `label` (`code`, `origin`). The live
   * console, its gateway and its page are untouched, so this is a notice, never the error screen.
   * "consoles" with `origin` and `code: "remote_host_not_paired"`: the page asked to switch to a console whose pairing
   * is gone; the shell opens the console sheet instead of switching.
   */
}

export type ColorMode = "system" | "dark" | "light";
export type FontScale = "small" | "default" | "large";

export interface FleetAppearance {
  readonly colorMode: ColorMode;
  readonly fontScale: FontScale;
}

export interface FleetConsoleTarget {
  readonly origin: string;
  readonly label: string;
  readonly host: string;
  readonly port: number;
  /** First 8 hex characters of the pinned certificate fingerprint. */
  readonly fingerprint: string;
  readonly active: boolean;
}

export interface FleetConsoleViewHandle {
  getAppearance(): Promise<FleetAppearance>;
  getLocale(): Promise<string | null>;
  setNavigationBarStyle(dark: boolean): void;
  completeScan(requestId: string, accessLink: string | null): void;
  retry(): void;
  resume(): void;
  dismissLinkError(): void;
  submitAccessLink(link: string): void;
  connectTo(origin: string): void;
  removeTarget(origin: string): void;
  /** The person's own name for a saved console; resolves false when native refuses it (blank, over 48, gone). */
  renameTarget(origin: string, label: string): Promise<boolean>;
  listTargets(): Promise<FleetConsoleTarget[]>;
  navigateBack(): Promise<boolean>;
}

interface NativeFleetConsoleViewHandle {
  getAppearance(): Promise<FleetAppearance>;
  getLocale?: () => Promise<string | null>;
  setNavigationBarStyle(dark: boolean): void;
  completeScan?: (requestId: string, accessLink: string | null) => void;
  retry(): void;
  resume(): void;
  dismissLinkError(): void;
  submitAccessLink(link: string): void;
  connectTo(origin: string): void;
  removeTarget(origin: string): void;
  /** The person's own name for a saved console; resolves false when native refuses it (blank, over 48, gone). */
  renameTarget(origin: string, label: string): Promise<boolean>;
  listTargets(): Promise<FleetConsoleTarget[]>;
  navigateBack(): Promise<boolean>;
}

interface FleetConsoleViewProps extends ViewProps {
  readonly onFleetEvent?: (event: NativeSyntheticEvent<FleetConsoleEvent>) => void;
}

const NativeFleetConsoleView = requireNativeViewManager<FleetConsoleViewProps>("FleetConsoleView") as ComponentType<
  FleetConsoleViewProps & RefAttributes<NativeFleetConsoleViewHandle>
>;

export const FleetConsoleView = forwardRef<FleetConsoleViewHandle, FleetConsoleViewProps>(function FleetConsoleView(props, ref) {
  const nativeRef = useRef<NativeFleetConsoleViewHandle>(null);
  useImperativeHandle(ref, () => ({
    retry(): void { nativeRef.current?.retry(); },
    resume(): void { nativeRef.current?.resume(); },
    dismissLinkError(): void { nativeRef.current?.dismissLinkError(); },
    submitAccessLink(link: string): void { nativeRef.current?.submitAccessLink(link); },
    connectTo(origin: string): void { nativeRef.current?.connectTo(origin); },
    removeTarget(origin: string): void { nativeRef.current?.removeTarget(origin); },
    async renameTarget(origin: string, label: string): Promise<boolean> {
      return (await nativeRef.current?.renameTarget(origin, label)) ?? false;
    },
    async listTargets(): Promise<FleetConsoleTarget[]> {
      return (await nativeRef.current?.listTargets()) ?? [];
    },
    async getAppearance(): Promise<FleetAppearance> {
      return (await nativeRef.current?.getAppearance()) ?? { colorMode: "system", fontScale: "default" };
    },
    async getLocale(): Promise<string | null> {
      return (await nativeRef.current?.getLocale?.()) ?? null;
    },
    setNavigationBarStyle(dark: boolean): void { nativeRef.current?.setNavigationBarStyle(dark); },
    completeScan(requestId: string, accessLink: string | null): void {
      nativeRef.current?.completeScan?.(requestId, accessLink);
    },
    async navigateBack(): Promise<boolean> {
      return (await nativeRef.current?.navigateBack()) ?? false;
    },
  }), []);
  return <NativeFleetConsoleView {...props} ref={nativeRef} />;
});
