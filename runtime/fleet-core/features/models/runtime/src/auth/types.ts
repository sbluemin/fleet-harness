export interface AuthStorageEntry {
  key: string;
  [extraField: string]: unknown;
}

export interface AuthValidationFailureMessageInput {
  providerId: string;
  status: AuthValidationFailureStatus;
  detail?: string;
}

export type AuthValidationFailureStatus =
  | "unauthorized"
  | "forbidden"
  | "timeout"
  | "network"
  | "server"
  | "unknown";

export type AuthValidationStatus = "success" | AuthValidationFailureStatus;

export interface AuthValidationResult {
  providerId: string;
  status: AuthValidationStatus;
  detail?: string;
}

export type AuthValidationFailureResult = AuthValidationResult & {
  status: AuthValidationFailureStatus;
};

export type AuthStorageData = Record<string, AuthStorageEntry>;

export interface AuthService {
  deleteApiKey(providerId: string): Promise<boolean>;
  getApiKey(providerId: string): Promise<string | undefined>;
  getEntry(providerId: string): Promise<AuthStorageEntry | undefined>;
  /**
   * 저장소 문서 전체를 단일 읽기로 스냅샷한다.
   * 둘 이상의 저장 키를 일관된 시점으로 함께 읽어야 할 때 쓴다.
   */
  readDocument?(): Promise<AuthStorageData>;
  setEntry(providerId: string, entry: AuthStorageEntry): Promise<void>;
  /**
   * 잠금 안에서 현재 항목을 읽어 다음 항목을 정한다. `undefined`를 돌려주면 쓰지 않는다.
   * 계정 목록처럼 "읽은 값이 그대로일 때만 쓴다"는 비교-교체가 필요한 쓰기에 쓴다.
   * 썼으면 true다.
   */
  updateEntry(
    providerId: string,
    mutate: (current: AuthStorageEntry | undefined) => AuthStorageEntry | undefined,
  ): Promise<boolean>;
  /**
   * 잠금 안에서 저장소 문서 전체를 읽어 다음 문서를 정한다. `undefined`를 돌려주면 쓰지 않는다.
   * 둘 이상의 저장 키를 한 잠금 안에서 원자적으로 갱신해야 할 때 쓴다. 썼으면 true다.
   */
  updateDocument(
    mutate: (current: AuthStorageData) => AuthStorageData | undefined,
  ): Promise<boolean>;
  listProviderIds(): Promise<string[]>;
  setApiKey(providerId: string, key: string): Promise<void>;
}

export interface CreateProviderAuthServiceDeps {
  /** 자격증명 파일의 절대 경로. 이 패키지는 데이터 루트를 스스로 찾지 않는다. */
  readonly authPath: string;
  readonly timeoutMs?: number;
}
