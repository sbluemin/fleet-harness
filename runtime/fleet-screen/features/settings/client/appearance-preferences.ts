import { useCallback, useRef, useSyncExternalStore } from "react";

import type { DevicePreferences } from "../../../slots/index.js";
import { LOCALE_STORAGE_KEY, type KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";

export type DeviceColorMode = "system" | "dark" | "light";
export type DeviceTextSize = "small" | "default" | "large";
export type ResolvedColorScheme = "dark" | "light";

/**
 * `shell.preferences`가 존재할 때(예: 모바일 앱) 화면이 읽는 기기 선호 스냅샷.
 * `shell.preferences === null`(웹·데스크톱)일 때는 훅이 `null`을 반환하며, 화면은
 * 서버 테마(`GlobalSettingsState.theme`) 또는 브라우저 저장소·`matchMedia`를 따른다.
 */
export interface DeviceAppearanceSnapshot {
  readonly colorMode: DeviceColorMode;
  readonly textSize: DeviceTextSize;
  readonly systemScheme: ResolvedColorScheme;
  readonly resolvedScheme: ResolvedColorScheme;
}

export function resolveColorModeScheme(
  colorMode: DeviceColorMode,
  systemScheme: ResolvedColorScheme,
): ResolvedColorScheme {
  return colorMode === "system" ? systemScheme : colorMode;
}

export function readDevicePreferencesSnapshot(
  preferences: DevicePreferences,
): DeviceAppearanceSnapshot {
  const colorMode = preferences.colorMode.get();
  const textSize = preferences.textSize.get();
  const systemScheme = preferences.systemScheme.get();
  return {
    colorMode,
    textSize,
    systemScheme,
    resolvedScheme: resolveColorModeScheme(colorMode, systemScheme),
  };
}

function sameSnapshot(
  left: DeviceAppearanceSnapshot | null,
  right: DeviceAppearanceSnapshot | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.colorMode === right.colorMode &&
    left.textSize === right.textSize &&
    left.systemScheme === right.systemScheme &&
    left.resolvedScheme === right.resolvedScheme
  );
}

/**
 * `shell.preferences` 구독 훅.
 * - `preferences !== null`: 런타임이 소유한 색상 모드·글자 크기·OS 극성을 실시간 구독한다.
 * - `preferences === null`: `null`을 반환한다(호출자는 서버 설정 또는 브라우저 저장소 경로를 사용).
 */
export function useDevicePreferences(
  preferences: DevicePreferences | null,
): DeviceAppearanceSnapshot | null {
  const cachedRef = useRef<DeviceAppearanceSnapshot | null>(null);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (preferences === null) return () => undefined;
      const unsubs = [
        preferences.colorMode.subscribe(onStoreChange),
        preferences.textSize.subscribe(onStoreChange),
        preferences.systemScheme.subscribe(onStoreChange),
      ];
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [preferences],
  );

  const getSnapshot = useCallback((): DeviceAppearanceSnapshot | null => {
    if (preferences === null) {
      cachedRef.current = null;
      return null;
    }
    const next = readDevicePreferencesSnapshot(preferences);
    if (!sameSnapshot(cachedRef.current, next)) {
      cachedRef.current = next;
    }
    return cachedRef.current;
  }, [preferences]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface PersistDisplayLanguageOptions<TLocale extends string> {
  /** 기기 저장소(`storage.device`). 서버를 바꾸거나 다시 열어도 마지막 선택 언어가 유지되게 기록한다. */
  readonly deviceStorage?: KeyValueStore | null;
  /** 지금 보는 서버의 전역 설정(`language`)에 기록한다. */
  readonly saveServerLanguage: (language: TLocale) => Promise<boolean>;
  /** 런타임이 직접 그리는 UI(권한 안내·지문 확인 등)에 언어를 알린다(`slots.shell.setLocale`). */
  readonly setShellLocale?: ((locale: string) => void) | null;
}

/**
 * 표시 언어 저장 계약: 기기 키(`fleet-console.locale`)와 지금 보는 서버 설정 둘 다에 쓴다.
 * 기기 키와 `shell.setLocale`은 즉시 반영하고, 서버 설정 저장 성공 여부를 돌려준다.
 */
export async function persistDisplayLanguage<TLocale extends string>(
  language: TLocale,
  options: PersistDisplayLanguageOptions<TLocale>,
): Promise<boolean> {
  try {
    options.deviceStorage?.set(LOCALE_STORAGE_KEY, language);
  } catch {
    // 기기 저장소 한도 초과 시에도 현재 세션과 서버 설정 반영은 계속 진행한다.
  }
  options.setShellLocale?.(language);
  return options.saveServerLanguage(language);
}
