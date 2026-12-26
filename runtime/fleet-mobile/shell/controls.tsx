/** Minimal shared controls for the native shell (fatal error retry button and scanner press feedback). */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
} from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import type { Palette } from "./palette";

/** Reduced-motion preference, followed live. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => subscription.remove();
  }, []);
  return reduced;
}

/** Press feedback matching the web press grammar (fade out over 150ms on release, 0ms under reduced motion). */
export function usePressFace(): {
  readonly face: Animated.Value;
  readonly onPressIn: () => void;
  readonly onPressOut: () => void;
  readonly clear: () => void;
} {
  const face = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();
  return useMemo(() => ({
    face,
    onPressIn: () => {
      face.stopAnimation();
      face.setValue(1);
    },
    onPressOut: () => {
      if (reduced) {
        face.setValue(0);
        return;
      }
      Animated.timing(face, { toValue: 0, duration: 150, easing: Easing.out(Easing.ease), useNativeDriver: false }).start();
    },
    clear: () => {
      face.stopAnimation();
      face.setValue(0);
    },
  }), [face, reduced]);
}

/** Overlay press face rendered underneath a button's label. */
export function PressLayer({ face, color, peak, shape }: {
  readonly face: Animated.Value;
  readonly color: string;
  readonly peak: number;
  readonly shape: StyleProp<ViewStyle>;
}): React.JSX.Element {
  useEffect(() => {
    face.stopAnimation();
    face.setValue(0);
  }, [face]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, shape, { backgroundColor: color, opacity: face.interpolate({ inputRange: [0, 1], outputRange: [0, peak] }) }]}
    />
  );
}

/** R3 overlay strength: the control's text color at 12%. */
export const OVERLAY_PEAK = 0.12;

/** Primary pill button used on the fatal shell error screen. */
export function Pill({ palette, label, onPress, disabled, style }: {
  readonly palette: Palette;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}): React.JSX.Element {
  const press = usePressFace();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[
        controls.pill,
        { backgroundColor: palette.inverse },
        disabled && controls.disabled,
        style,
      ]}
    >
      <PressLayer face={press.face} color={palette.onInverse} peak={OVERLAY_PEAK} shape={controls.pillShape} />
      <Text numberOfLines={1} style={[controls.pillLabel, { color: palette.onInverse }]}>{label}</Text>
    </Pressable>
  );
}

const controls = StyleSheet.create({
  pill: {
    height: 48,
    paddingHorizontal: 22,
    borderRadius: 24,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: 8,
    maxWidth: "100%",
  },
  pillLabel: { fontSize: 16, fontWeight: "600", flexShrink: 1 },
  disabled: { opacity: 0.4 },
  pillShape: { borderRadius: 24 },
});
