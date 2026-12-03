import { LOCALE_STORAGE_KEY, type KeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";

export interface PersistDisplayLanguageOptions<TLocale extends string> {
  /** 기기 저장소(`storage.device`). 서버를 바꾸거나 다시 열어도 마지막 선택 언어가 유지되게 기록한다. */
  readonly deviceStorage?: KeyValueStore | null;
  /** 지금 보는 서버의 전역 설정(`language`)에 기록한다. */
  readonly saveServerLanguage: (language: TLocale) => Promise<boolean>;
}

/**
 * 표시 언어 저장 계약: 기기 키(`fleet-console.locale`)와 지금 보는 서버 설정 둘 다에 쓴다.
 * 기기 키 반영 시 `ScreenAppearanceBridge`가 `slots.shell.setLocale`을 한 곳에서 호출한다.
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
  return options.saveServerLanguage(language);
}
