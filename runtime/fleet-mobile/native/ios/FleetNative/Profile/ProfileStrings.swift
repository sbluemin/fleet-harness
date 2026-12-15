import Foundation

struct ProfileStrings: Sendable {
  let isKorean: Bool

  init(languageCode: String? = nil) {
    let resolved = languageCode ?? Locale.preferredLanguages.first ?? Locale.current.identifier
    self.isKorean = resolved.lowercased().hasPrefix("ko")
  }

  var languageParam: String { isKorean ? "ko" : "en" }

  var title: String { isKorean ? "사령관 프로필" : "Commodore Profile" }
  var loading: String { isKorean ? "프로필 불러오는 중…" : "Loading profile…" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }
  var save: String { isKorean ? "저장" : "Save" }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var close: String { isKorean ? "닫기" : "Close" }
  var editName: String { isKorean ? "이름 편집" : "Edit Name" }
  var clearName: String { isKorean ? "이름 비우기" : "Clear Name" }
  var nameFieldPlaceholder: String { isKorean ? "사령관 별칭" : "Commodore alias" }
  var nameEditHint: String {
    isKorean
      ? "비워 두면 연결된 작전 구역 이름이나 기본 이름이 표시됩니다."
      : "Leave empty to use the linked theater or default name."
  }

  var statusTurn: String { isKorean ? "응답 중" : "Working" }
  var statusRetrying: String { isKorean ? "재시도 대기" : "Retrying" }
  var statusError: String { isKorean ? "오류" : "Error" }
  var statusAutonomous: String { isKorean ? "자율 운영" : "Autonomous" }
  var statusInactive: String { isKorean ? "대기" : "Inactive" }
  var boardUnavailable: String { isKorean ? "보드 연결 불가" : "Board unavailable" }

  func usageLine(session: Int, costUsd: Double, actions: Int) -> String {
    let cost = String(format: "$%.2f", costUsd)
    return isKorean
      ? "세션 \(session) · \(cost) · 처리 \(actions)건"
      : "Session \(session) · \(cost) · \(actions) actions"
  }

  var descriptionSection: String { isKorean ? "사령관 설명" : "Description" }
  var descriptionPlaceholder: String {
    isKorean
      ? "사령관이 맡은 역할, 기준, 참고 사항을 적어 두세요."
      : "Describe this Commodore's role, guidelines, and standing context."
  }
  func descriptionFooter(rev: Int, count: Int, max: Int) -> String {
    isKorean ? "리비전 \(rev) · \(count)/\(max)자" : "Rev \(rev) · \(count)/\(max) chars"
  }
  var savedNotice: String { isKorean ? "저장되었습니다." : "Saved." }

  var theatersSection: String { isKorean ? "연결된 작전 구역" : "Theaters" }
  var theatersEmpty: String {
    isKorean ? "연결된 작전 구역이 없습니다." : "No theaters linked."
  }
  var theatersHint: String {
    isKorean
      ? "연결한 폴더는 이 사령관과 목표의 작업 구역으로 사용됩니다."
      : "Linked folders are used as working theaters for this Commodore."
  }
  var theaterMissing: String { isKorean ? "경로 없음" : "Missing" }
  var addTheater: String { isKorean ? "작전 구역 연결" : "Link Theater" }
  var removeTheater: String { isKorean ? "연결 해제" : "Remove" }
  var removeTheaterTitle: String { isKorean ? "작전 구역 연결 해제" : "Remove Theater" }
  func removeTheaterMessage(_ label: String) -> String {
    isKorean
      ? "'\(label)'을(를) 이 사령관의 작전 구역 목록에서 제거합니다. 디스크의 파일은 삭제되지 않습니다."
      : "Remove '\(label)' from this Commodore's theaters. Files on disk are not deleted."
  }

  var folderBrowserTitle: String { isKorean ? "작전 구역 폴더 선택" : "Choose Theater Folder" }
  var folderUp: String { isKorean ? "상위 폴더" : "Parent Folder" }
  var folderFilterPlaceholder: String { isKorean ? "폴더 검색" : "Filter folders" }
  var folderUseCurrent: String { isKorean ? "현재 폴더 선택" : "Use Current Folder" }
  var folderNoSubfolders: String { isKorean ? "하위 폴더가 없습니다." : "No subfolders." }
  var folderInaccessible: String { isKorean ? "접근 불가" : "Inaccessible" }
  var folderTruncated: String {
    isKorean ? "일부 폴더만 표시되었습니다." : "Showing a subset of folders."
  }

  var trustConfirmTitle: String { isKorean ? "폴더 신뢰 확인" : "Confirm Folder Trust" }
  func trustConfirmMessage(path: String) -> String {
    isKorean
      ? "'\(path)' 폴더를 신뢰하고 이 사령관의 작전 구역으로 연결하시겠습니까?\n\n연결 시 Claude Code가 해당 프로젝트의 설정·도구를 신뢰하도록 동의(claudeTrustConsent)합니다."
      : "Trust '\(path)' and link it as a theater for this Commodore?\n\nLinking confirms Claude Code project trust consent for this folder."
  }
  var trustConfirmAction: String { isKorean ? "신뢰하고 연결" : "Trust & Link" }

  var modelSection: String { isKorean ? "모델 설정" : "Model Settings" }
  var commodoreModelLabel: String { isKorean ? "사령관 모델" : "Commodore Model" }
  var commodoreModelHint: String {
    isKorean ? "다음 턴부터 적용됩니다." : "Applies starting from the next turn."
  }
  var commanderModelLabel: String { isKorean ? "목표 지휘관 모델" : "Objective Commander Model" }
  var commanderModelHint: String {
    isKorean
      ? "사령관이 만드는 목표의 기본 지휘관 모델입니다."
      : "Default Commander model for objectives created by this Commodore."
  }
  var defaultTag: String { isKorean ? "기본값" : "Default" }
  var routingLabel: String { isKorean ? "AI Gateway 자동 라우팅" : "AI Gateway Routing" }
  var useDefaultModel: String { isKorean ? "기본값 사용" : "Use Default" }
  var useAutoRouting: String { isKorean ? "자동 라우팅 사용" : "Use Auto Routing" }
  var effortLabel: String { isKorean ? "추론 강도" : "Effort" }
  var speedLabel: String { isKorean ? "속도" : "Speed" }
  var speedStandard: String { isKorean ? "일반" : "Standard" }
  var speedFast: String { isKorean ? "Fast" : "Fast" }
  var speedUltrafast: String { isKorean ? "Ultrafast" : "Ultrafast" }
  var rosterEmpty: String {
    isKorean ? "사용 가능한 모델 로스터가 없습니다." : "No models available in roster."
  }

  var sessionSection: String { isKorean ? "세션 설정" : "Session Settings" }
  var autoMemoryLabel: String { isKorean ? "Claude Code 자동 기억" : "Claude Code Auto Memory" }
  var autoMemoryOnHint: String {
    isKorean
      ? "앞으로 생성되는 지휘관 세션에 자동 기억을 켭니다."
      : "Future Commander sessions inherit auto memory enabled."
  }
  var autoMemoryOffHint: String {
    isKorean
      ? "앞으로 생성되는 지휘관 세션에 자동 기억을 끕니다."
      : "Future Commander sessions inherit auto memory disabled."
  }

  var dangerSection: String { isKorean ? "위험 구역" : "Danger Zone" }
  var deleteCommodore: String { isKorean ? "사령관 삭제" : "Delete Commodore" }
  var deleteTitle: String { isKorean ? "사령관 영구 삭제" : "Permanently Delete Commodore" }
  var deletePreviewLoading: String { isKorean ? "삭제 영향 확인 중…" : "Checking deletion impact…" }
  var deletePreservesTheaters: String {
    isKorean
      ? "연결된 작전 구역 폴더와 파일은 보존됩니다. 사령관 기록·기억·소유 목표는 영구 삭제됩니다."
      : "Linked theater folders on disk are preserved. Commodore history, memory, and owned objectives are permanently deleted."
  }
  func deleteImpactSummary(_ preview: ProfileDeletePreview) -> String {
    let size = ByteCountFormatter.string(fromByteCount: preview.diskBytes, countStyle: .file)
    let sizeLabel = preview.diskBytesTruncated ? "\(size)+" : size
    if isKorean {
      return "목표 \(preview.objectivesTotal)개(진행 \(preview.objectivesActive) · 보관 \(preview.objectivesArchived)), 실행 세션 \(preview.runningSessions)개, 기억 \(preview.memoryEntries)개, 데이터 \(sizeLabel)"
    }
    return "\(preview.objectivesTotal) objectives (\(preview.objectivesActive) active, \(preview.objectivesArchived) archived), \(preview.runningSessions) running sessions, \(preview.memoryEntries) memories, \(sizeLabel)"
  }
  var deleteActiveTurnWarning: String {
    isKorean
      ? "현재 사령관 턴이 실행 중입니다. 삭제하면 진행 중인 작업이 중단됩니다."
      : "A turn is currently running and will be interrupted."
  }
  var deleteLegacyWarning: String {
    isKorean
      ? "레거시 데이터 경로가 포함되어 있습니다."
      : "Includes legacy data paths."
  }
  func deleteConfirmPrompt(_ alias: String) -> String {
    isKorean
      ? "계속하려면 사령관 이름 '\(alias)'을(를) 정확히 입력하세요."
      : "Type '\(alias)' exactly to confirm deletion."
  }
  var deleteConfirmButton: String { isKorean ? "영구 삭제" : "Delete Permanently" }
  var deletedBanner: String {
    isKorean ? "사령관이 삭제되었습니다." : "Commodore has been deleted."
  }

  func errorMessage(_ error: Error) -> String {
    if let apiError = error as? ProfileAPIError, let code = apiError.serverCode {
      switch code {
      case "claude_trust_invalid_config":
        return isKorean
          ? "Claude 설정 파일이 손상되어 폴더 신뢰를 기록할 수 없습니다."
          : "Claude configuration is invalid and folder trust could not be recorded."
      case "claude_trust_lock_busy":
        return isKorean
          ? "다른 작업이 Claude 설정을 수정 중입니다. 잠시 후 다시 시도하세요."
          : "Claude configuration is locked by another process. Please retry."
      case "invalid_folder_grant", "invalid_folder", "invalid_path":
        return isKorean
          ? "유효하지 않은 폴더 경로이거나 권한이 만료되었습니다."
          : "Invalid folder path or expired folder grant."
      case "forbidden":
        return isKorean ? "해당 폴더에 접근할 권한이 없습니다." : "Access to this folder is forbidden."
      case "unknown_commodore", "theater_unavailable":
        return isKorean ? "사령관을 찾을 수 없습니다." : "Commodore not found."
      case "commodore_unavailable":
        return isKorean ? "사령관 기능을 사용할 수 없습니다." : "Commodore service unavailable."
      case "model_not_in_roster":
        return isKorean ? "선택한 모델이 현재 로스터에 없습니다." : "Selected model is not in the roster."
      default:
        return isKorean ? "요청 실패 (\(code))" : "Request failed (\(code))"
      }
    }
    return isKorean ? "요청을 처리하지 못했습니다." : "Could not complete request."
  }
}
