import type { ConsoleDataDirectory, ConsoleDataFile } from "@fleet-console/protocol/lifecycle/console-data";

export interface ConsolePathPort {
  /**
   * Fleet 데이터 루트. 호스트 공용 디렉터리(`desktop/`·`computer-use/`)가 사는 자리다.
   * 사용자가 Console에서 고르는 값은 여기가 아니라 `consoleDataDir`에 산다.
   */
  readonly fleetDataDir: string;
  /**
   * 이 Console 인스턴스의 슬롯. 설정·자격증명·워크스페이스처럼 그 인스턴스와 수명을
   * 같이하는 것이 사는 자리이고, 채널·체크아웃·override마다 다르다.
   */
  readonly consoleDataDir: string;
  /** Console 데이터 파일의 절대 경로. 기능은 폴더에 이름을 이어 붙이지 않고 자기 파일을 여기서 받는다. */
  consoleFile(name: ConsoleDataFile): string;
  /** 옛 자리에서 옮기지 못한 폴더까지 아는 절대 경로. 없으면 `consoleDataDir` 아래 표의 자리다. */
  consoleDirectory?(name: ConsoleDataDirectory): string;
  resolveCommodoreTheaterPath(commodoreId: string, theaterId: string): string | null;
  listCommodoreTheaters(commodoreId: string): readonly { readonly id: string; readonly label: string }[];
  resolveObjectiveOwner(objectiveId: string): string | null;
  resolveObjectiveTheaterId?(objectiveId: string): string | null;
  resolveObjectivePath?(objectiveId: string): string | null;
  /** 목표 세션에만 붙는 launch 시점 작업 범위. 일반 세션은 undefined다. */
  resolveObjectiveAdditionalDirectories?(objectiveId: string): readonly string[] | undefined;
  canonicalizeTheaterPath(cwd: string): string;
  workspaceHash(canonicalCwd: string): string;
  /**
   * 디렉터리 단위 배타 실행. 같은 저장소를 두 프로세스가 동시에 옮기는 것을 막는다
   * (마이그레이션·압축처럼 중간 상태가 읽히면 안 되는 작업).
   */
  withDirectoryLock<T>(lockDir: string, objectiveRecord: () => T): T;
}
