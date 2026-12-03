import { requireNativeViewManager } from "expo-modules-core";
import { forwardRef, useImperativeHandle, useRef } from "react";
import type { ComponentType, RefAttributes } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

/** Native-to-RN events retained after moving console management into `@fleet-console/screen` (mobile-internal-spec §8.1). */
export interface FleetConsoleEvent {
  readonly type:
    | "connected"
    | "error"
    | "insets"
    | "appearance"
    | "chrome"
    | "edge"
    | "colors"
    | "locale"
    | "scan-request";
  /** On "error": fatal local gateway, embedded asset, or WebView renderer error code. */
  readonly code?: string;
  /** On "connected": the page came back after its web content process died, so transient state was lost. */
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
}

export type ColorMode = "system" | "dark" | "light";
export type FontScale = "small" | "default" | "large";

export interface FleetAppearance {
  readonly colorMode: ColorMode;
  readonly fontScale: FontScale;
}

export interface FleetConsoleViewHandle {
  getAppearance(): Promise<FleetAppearance>;
  getLocale(): Promise<string | null>;
  setNavigationBarStyle(dark: boolean): void;
  completeScan(requestId: string, accessLink: string | null): void;
  retry(): void;
  resume(): void;
  navigateBack(): Promise<boolean>;
}

interface NativeFleetConsoleViewHandle {
  getAppearance(): Promise<FleetAppearance>;
  getLocale?: () => Promise<string | null>;
  setNavigationBarStyle(dark: boolean): void;
  completeScan?: (requestId: string, accessLink: string | null) => void;
  retry(): void;
  resume(): void;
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
    async getAppearance(): Promise<FleetAppearance> {
      return (await nativeRef.current?.getAppearance()) ?? { colorMode: "system", fontScale: "default" };
    },
    async getLocale(): Promise<string | null> {
      return (await nativeRef.current?.getLocale?.()) ?? null;
    },
    setNavigationBarStyle(dark: boolean): void {
      nativeRef.current?.setNavigationBarStyle(dark);
    },
    completeScan(requestId: string, accessLink: string | null): void {
      nativeRef.current?.completeScan?.(requestId, accessLink);
    },
    retry(): void {
      nativeRef.current?.retry();
    },
    resume(): void {
      nativeRef.current?.resume();
    },
    async navigateBack(): Promise<boolean> {
      return (await nativeRef.current?.navigateBack()) ?? false;
    },
  }), []);
  return <NativeFleetConsoleView {...props} ref={nativeRef} />;
});
