import { useEffect, useRef } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";

import { OVERLAY_PEAK, PressLayer, usePressFace } from "./controls";
import { SCANNER } from "./palette";
import type { shellStrings } from "./strings";

export interface QrScannerOverlayProps {
  readonly insets: { readonly top: number; readonly bottom: number };
  readonly strings: ReturnType<typeof shellStrings>;
  readonly scanError: string | null;
  readonly onBarcodeScanned: (event: { readonly data: string }) => void;
  readonly onCancel: () => void;
}

/**
 * Lazy-loaded QR scanner overlay. Kept out of the root entry module so
 * `expo-camera` and `useCameraPermissions()` do not initialize `CameraManagerGlobal`
 * during app startup before a user actually requests pairing.
 */
export default function QrScannerOverlay({
  insets,
  strings,
  scanError,
  onBarcodeScanned,
  onCancel,
}: QrScannerOverlayProps): React.JSX.Element {
  const [permission, requestPermission] = useCameraPermissions();
  const requestedOnOpenRef = useRef(false);

  useEffect(() => {
    if (requestedOnOpenRef.current) return;
    requestedOnOpenRef.current = true;
    if (permission?.granted !== true) {
      void requestPermission();
    }
  }, [permission?.granted, requestPermission]);

  return (
    <View style={styles.scanner}>
      {permission?.granted === true ? (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={onBarcodeScanned}
        />
      ) : null}
      <EdgeWash color={SCANNER.bg} edge="top" height={insets.top + 56} />
      <View style={[styles.viewfinder, { marginTop: insets.top + 190 }]}>
        {permission?.granted === true ? (
          <>
            <View style={[styles.corner, styles.cornerTopLeft]} />
            <View style={[styles.corner, styles.cornerTopRight]} />
            <View style={[styles.corner, styles.cornerBottomLeft]} />
            <View style={[styles.corner, styles.cornerBottomRight]} />
          </>
        ) : null}
      </View>
      <Text style={styles.scanCaption}>
        {permission?.granted === true
          ? strings.scanCaption
          : permission?.canAskAgain === false ? strings.cameraOff(Platform.OS === "ios") : strings.cameraAsk}
      </Text>
      {scanError ? <Text style={styles.scanError}>{scanError}</Text> : null}
      <EdgeWash color={SCANNER.bg} edge="bottom" height={insets.bottom + 72} />
      <View style={[styles.scanBar, { bottom: 28 + insets.bottom }]}>
        {permission?.granted !== true && permission?.canAskAgain !== false ? (
          <ScanButton label={strings.allowCamera} inverse onPress={() => { void requestPermission(); }} />
        ) : null}
        <ScanButton label={strings.cancel} onPress={onCancel} />
      </View>
    </View>
  );
}

function ScanButton({ label, onPress, inverse }: {
  readonly label: string;
  readonly onPress: () => void;
  readonly inverse?: boolean;
}): React.JSX.Element {
  const press = usePressFace();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.scanButton, inverse && styles.scanButtonInverse]}
    >
      <PressLayer face={press.face} color={inverse ? SCANNER.inverseInk : SCANNER.ink} peak={OVERLAY_PEAK} shape={styles.scanButtonShape} />
      <Text style={[styles.scanButtonLabel, inverse && styles.scanButtonInverseLabel]}>{label}</Text>
    </Pressable>
  );
}

/** Soft edge veil spanning the system bar and scanner controls. */
function EdgeWash({ color, edge, height }: {
  readonly color: string;
  readonly edge: "top" | "bottom";
  readonly height: number;
}): React.JSX.Element {
  const clear = color.length === 7 ? `${color}00` : "transparent";
  const veil = color.length === 7 ? `${color}E0` : color;
  const mid = color.length === 7 ? `${color}8C` : clear;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        height,
        ...(edge === "top" ? { top: 0 } : { bottom: 0 }),
        experimental_backgroundImage: [
          {
            type: "linear-gradient",
            direction: edge === "top" ? "to bottom" : "to top",
            colorStops: [
              { color: veil, positions: ["0%"] },
              { color: mid, positions: ["55%"] },
              { color: clear, positions: ["100%"] },
            ],
          },
        ],
      }}
    />
  );
}

const styles = StyleSheet.create({
  scanner: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: SCANNER.bg, alignItems: "center" },
  viewfinder: { width: 240, height: 240 },
  corner: { position: "absolute", width: 36, height: 36, borderColor: SCANNER.ink },
  cornerTopLeft: { top: 0, left: 0, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 24 },
  cornerTopRight: { top: 0, right: 0, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 24 },
  cornerBottomLeft: { bottom: 0, left: 0, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 24 },
  cornerBottomRight: { bottom: 0, right: 0, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 24 },
  scanCaption: { color: SCANNER.caption, fontSize: 15, lineHeight: 21, marginTop: 28, paddingHorizontal: 32, textAlign: "center" },
  scanError: { color: SCANNER.danger, fontSize: 14, lineHeight: 20, marginTop: 8, paddingHorizontal: 32, textAlign: "center" },
  scanBar: { position: "absolute", left: 16, right: 16, flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10 },
  scanButton: { height: 44, paddingHorizontal: 18, borderRadius: 22, backgroundColor: SCANNER.button, alignItems: "center", justifyContent: "center" },
  scanButtonShape: { borderRadius: 22 },
  scanButtonLabel: { color: SCANNER.ink, fontSize: 15 },
  scanButtonInverse: { backgroundColor: SCANNER.ink },
  scanButtonInverseLabel: { color: SCANNER.inverseInk, fontWeight: "600" },
});
