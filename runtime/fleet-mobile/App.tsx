import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useColorScheme,
} from "react-native";
import type { AppStateStatus } from "react-native";

import { FleetConsoleView } from "./modules/fleet-console-view/src";
import type { FleetAppearance, FleetConsoleEvent, FleetConsoleViewHandle } from "./modules/fleet-console-view/src";
import { Pill } from "./shell/controls";
import { PALETTE, SCANNER, mergeCustomColors } from "./shell/palette";
import type { CustomColors, Palette } from "./shell/palette";
import { shellStrings } from "./shell/strings";

const LazyQrScannerOverlay = lazy(() => import("./shell/qr-scanner"));

type ShellState = "booting" | "connected" | "error";

type WindowInsets = { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };

const NO_INSETS: WindowInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The surfaces the page reports behind the status bar and the gesture bar. */
type Chrome = { readonly top: "bg" | "bg-deep" | "scrim"; readonly bottom: "bg" | "bg-deep" | "surface" | "scrim" };

const PLAIN_CHROME: Chrome = { top: "bg", bottom: "bg" };
const CHROME_FILL = { bg: "bg", "bg-deep": "bgDeep", surface: "surface", scrim: "bgUnderScrim" } as const;
const CUSTOM_CHROME_FILL = { bg: "bg", "bg-deep": "bgDeep", surface: "surface", scrim: "scrim" } as const;

const RECOVERED_NOTICE_MS = 8000;

const WORDMARK_FONT = Platform.select({ ios: "ui-serif", android: "serif", default: "serif" });

/**
 * Minimal React Native shell (mobile-internal-spec §4.4, §8.1).
 *
 * Mounts the full-screen native WebView, syncs system bars/background with the document,
 * overlays the QR camera when requested via `scan-request`, shows a boot splash or fatal
 * gateway/renderer error screen, forwards foreground `resume()`, and passes unhandled Back
 * presses through to the OS.
 */
export default function App(): React.JSX.Element {
  const consoleRef = useRef<FleetConsoleViewHandle>(null);
  const [state, setState] = useState<ShellState>("booting");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [insets, setInsets] = useState<WindowInsets>(NO_INSETS);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<FleetAppearance>({ colorMode: "system", fontScale: "default" });
  const [customColors, setCustomColors] = useState<CustomColors | null>(null);
  const [shellLocale, setShellLocale] = useState<string | null>(null);
  const [chrome, setChrome] = useState<Chrome>(PLAIN_CHROME);
  // Set only after the page opts in. While on, chrome tokens control bar icon contrast only.
  const [edge, setEdge] = useState(false);
  // Shown briefly after native reloads the WebView following a renderer process crash.
  const [pageRecovered, setPageRecovered] = useState(false);

  const systemScheme = useColorScheme();
  const dark = customColors
    ? customColors.scheme === "dark"
    : (appearance.colorMode === "system" ? systemScheme !== "light" : appearance.colorMode === "dark");
  const palette = PALETTE[dark ? "dark" : "light"];
  const strings = useMemo(() => shellStrings(shellLocale ?? undefined), [shellLocale]);
  const styles = useMemo(() => paint(palette), [palette]);

  // Latch preventing repeated barcode callbacks from submitting the same QR code twice.
  const scannedRef = useRef(false);
  // Active async QR scan request id from POST /app/v1/scan (mobile-internal-spec §4.3).
  const pendingScanRequestRef = useRef<string | null>(null);

  useEffect(() => {
    consoleRef.current?.resume();
    return AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") consoleRef.current?.resume();
    }).remove;
  }, []);

  useEffect(() => {
    consoleRef.current?.getAppearance().then(setAppearance, () => {});
    consoleRef.current?.getLocale().then((loc) => { if (loc) setShellLocale(loc); }, () => {});
  }, []);

  useEffect(() => {
    if (!pageRecovered) return;
    AccessibilityInfo.announceForAccessibility(strings.pageRecovered);
    const timer = setTimeout(() => setPageRecovered(false), RECOVERED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [pageRecovered, strings]);

  const onFleetEvent = useCallback(({ nativeEvent }: { nativeEvent: FleetConsoleEvent }): void => {
    switch (nativeEvent.type) {
      case "insets": {
        const nextTop = nativeEvent.insetTop ?? 0;
        const nextRight = nativeEvent.insetRight ?? 0;
        const nextBottom = nativeEvent.insetBottom ?? 0;
        const nextLeft = nativeEvent.insetLeft ?? 0;
        setInsets((prev) =>
          prev.top === nextTop &&
          prev.right === nextRight &&
          prev.bottom === nextBottom &&
          prev.left === nextLeft
            ? prev
            : { top: nextTop, right: nextRight, bottom: nextBottom, left: nextLeft },
        );
        return;
      }
      case "appearance":
        if (nativeEvent.colorMode && nativeEvent.fontScale) {
          const colorMode = nativeEvent.colorMode;
          const fontScale = nativeEvent.fontScale;
          setAppearance((prev) =>
            prev.colorMode === colorMode && prev.fontScale === fontScale
              ? prev
              : { colorMode, fontScale },
          );
        }
        return;
      case "chrome": {
        const top = nativeEvent.top ?? "bg";
        const bottom = nativeEvent.bottom ?? "bg";
        setChrome((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
        return;
      }
      case "edge":
        setEdge(nativeEvent.on === true);
        return;
      case "colors":
        setCustomColors((prev) => mergeCustomColors(prev, nativeEvent));
        return;
      case "locale":
        if (nativeEvent.locale) setShellLocale(nativeEvent.locale);
        return;
      case "scan-request":
        if (nativeEvent.request) {
          pendingScanRequestRef.current = nativeEvent.request;
          scannedRef.current = false;
          setScanError(null);
          setScanning(true);
        }
        return;
      case "connected":
        setChrome((prev) =>
          prev.top === PLAIN_CHROME.top && prev.bottom === PLAIN_CHROME.bottom ? prev : PLAIN_CHROME,
        );
        setPageRecovered(nativeEvent.recovered === true);
        setState("connected");
        setErrorCode(null);
        return;
      case "error":
        if (pendingScanRequestRef.current) {
          const reqId = pendingScanRequestRef.current;
          pendingScanRequestRef.current = null;
          consoleRef.current?.completeScan(reqId, null);
        }
        setScanning(false);
        setScanError(null);
        setChrome(PLAIN_CHROME);
        setPageRecovered(false);
        setState("error");
        setErrorCode(nativeEvent.code ?? "unknown");
        return;
    }
  }, []);

  const retry = useCallback((): void => {
    setErrorCode(null);
    setState("booting");
    consoleRef.current?.retry();
  }, []);

  const cancelPendingScan = useCallback((): void => {
    const reqId = pendingScanRequestRef.current;
    pendingScanRequestRef.current = null;
    setScanError(null);
    setScanning(false);
    if (reqId) consoleRef.current?.completeScan(reqId, null);
  }, []);

  const onBarcodeScanned = useCallback(({ data }: { readonly data: string }): void => {
    if (scannedRef.current) return;
    const link = data.trim();
    if (!link.toLowerCase().startsWith("fleet://")) {
      setScanError(strings.notFleetCode);
      return;
    }
    scannedRef.current = true;
    setScanError(null);
    setScanning(false);
    const reqId = pendingScanRequestRef.current;
    pendingScanRequestRef.current = null;
    if (reqId) consoleRef.current?.completeScan(reqId, link);
  }, [strings]);

  useEffect(() => {
    if (!scanning) scannedRef.current = false;
  }, [scanning]);

  useEffect(() => {
    const onBack = (): boolean => {
      if (scanning) {
        cancelPendingScan();
        return true;
      }
      if (state !== "connected") {
        // Boot splash or fatal error: never swallow Back so the OS returns to the caller or home.
        return false;
      }
      const view = consoleRef.current;
      if (!view) return false;
      void view.navigateBack().then(
        (consumed) => {
          if (!consumed) BackHandler.exitApp();
        },
        () => {
          BackHandler.exitApp();
        },
      );
      return true;
    };
    const subscription = BackHandler.addEventListener("hardwareBackPress", onBack);
    return () => subscription.remove();
  }, [scanning, state, cancelPendingScan]);

  const pageShown = state === "connected" && !scanning;
  const overlayVisible = state !== "connected" && !scanning;
  const consoleAccessibilityHidden = state !== "connected" || scanning;
  const surfaceColor = scanning ? SCANNER.bg : (customColors?.bg ?? palette.bg);

  // A bar under the page's scrim is a dark face in either mode, so its icons turn light.
  const topDimmed = pageShown && chrome.top === "scrim";
  const bottomDimmed = pageShown && chrome.bottom === "scrim";

  useEffect(() => {
    consoleRef.current?.setNavigationBarStyle(scanning || dark || bottomDimmed);
  }, [scanning, dark, bottomDimmed]);

  return (
    <View style={[styles.root, { backgroundColor: surfaceColor }]}>
      <StatusBar
        barStyle={scanning || dark || topDimmed ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />
      <View
        style={[styles.console, { backgroundColor: customColors?.bg ?? palette.bg }]}
        collapsable={false}
        accessibilityElementsHidden={consoleAccessibilityHidden}
        importantForAccessibility={consoleAccessibilityHidden ? "no-hide-descendants" : "auto"}
      >
        <FleetConsoleView ref={consoleRef} style={styles.console} onFleetEvent={onFleetEvent} />
      </View>
      {pageShown && !edge ? (
        <>
          <View
            pointerEvents="none"
            style={[
              styles.band,
              {
                top: 0,
                height: insets.top,
                backgroundColor: customColors
                  ? customColors[CUSTOM_CHROME_FILL[chrome.top]]
                  : palette[CHROME_FILL[chrome.top]],
              },
            ]}
          />
          <View
            pointerEvents="none"
            style={[
              styles.band,
              {
                bottom: 0,
                height: insets.bottom,
                backgroundColor: customColors
                  ? customColors[CUSTOM_CHROME_FILL[chrome.bottom]]
                  : palette[CHROME_FILL[chrome.bottom]],
              },
            ]}
          />
        </>
      ) : null}
      {pageShown && pageRecovered ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${strings.pageRecovered} ${strings.close}`}
          onPress={() => setPageRecovered(false)}
          style={[styles.notice, { top: insets.top + 8 }]}
        >
          <Text style={styles.noticeText}>{strings.pageRecovered}</Text>
        </Pressable>
      ) : null}
      {overlayVisible ? (
        <View style={[styles.cover, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.center} accessible={state !== "error"} accessibilityRole="summary">
            <Text style={styles.wordmark}>{strings.wordmark}</Text>
            {state === "error" ? (
              <>
                <Text style={[styles.centerText, { color: palette.danger }]}>{strings.failed}</Text>
                <Text style={styles.centerText}>{strings.describe(errorCode ?? undefined)}</Text>
                <Pill palette={palette} label={strings.retry} onPress={retry} />
              </>
            ) : null}
          </View>
        </View>
      ) : null}
      {scanning ? (
        <Suspense fallback={<View style={styles.scanner} />}>
          <LazyQrScannerOverlay
            insets={insets}
            strings={strings}
            scanError={scanError}
            onBarcodeScanned={onBarcodeScanned}
            onCancel={cancelPendingScan}
          />
        </Suspense>
      ) : null}
    </View>
  );
}

function paint(p: Palette) {
  return StyleSheet.create({
    root: { flex: 1 },
    console: { flex: 1, backgroundColor: p.bg },
    cover: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: p.bg },
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 36 },
    wordmark: { color: p.text, fontFamily: WORDMARK_FONT, fontSize: 30, lineHeight: 36, fontWeight: "500", letterSpacing: -0.3 },
    centerText: { color: p.textMuted, fontSize: 15, lineHeight: 22, textAlign: "center", flexShrink: 1 },
    band: { position: "absolute", left: 0, right: 0 },
    notice: { position: "absolute", left: 16, right: 16, backgroundColor: p.inverse, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12 },
    noticeText: { color: p.onInverse, fontSize: 14, lineHeight: 20 },
    scanner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: SCANNER.bg },
  });
}
