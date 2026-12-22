import Foundation

struct ProfileStrings: Sendable {
  let isKorean: Bool

  init(languageCode: String? = nil) {
    let resolved = languageCode ?? FleetAppLanguage.resolvedLocaleIdentifier
    self.isKorean = resolved.lowercased().hasPrefix("ko")
  }

  var languageParam: String { isKorean ? "ko" : "en" }

  var title: String { isKorean ? "사령관 설정" : "Commodore settings" }
  var editLook: String { isKorean ? "이름·모양 바꾸기" : "Name and look" }
  var loading: String { isKorean ? "프로필 불러오는 중…" : "Loading profile…" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }
  var save: String { isKorean ? "저장" : "Save" }
  var cancel: String { isKorean ? "취소" : "Cancel" }
  var close: String { isKorean ? "닫기" : "Close" }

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
  var addTheater: String { isKorean ? "작전 구역 추가" : "Add Theater" }
  var removeTheater: String { isKorean ? "연결 해제" : "Remove" }
  var removeTheaterTitle: String { isKorean ? "작전 구역 연결 해제" : "Remove Theater" }
  func removeTheaterMessage(_ label: String) -> String {
    isKorean
      ? "'\(label)'을(를) 이 사령관의 작전 구역 목록에서 제거합니다. 디스크의 파일은 삭제되지 않습니다."
      : "Remove '\(label)' from this Commodore's theaters. Files on disk are not deleted."
  }

  var folderBrowserTitle: String { isKorean ? "작전 구역 폴더 선택" : "Choose Theater Folder" }
  // Console `chrome.directoryBrowser.*`
  var folderEnterPath: String { isKorean ? "경로 입력" : "Enter path" }
  func folderJumpPlaceholder(_ example: String) -> String {
    isKorean ? "경로 입력 — 예: \(example)" : "Go to path — e.g. \(example)"
  }
  var folderGo: String { isKorean ? "이동" : "Go" }
  var folderPath: String { isKorean ? "경로" : "Path" }
  var folderUp: String { isKorean ? "상위 폴더" : "Parent Folder" }
  var folderFilterPlaceholder: String { isKorean ? "폴더 검색" : "Filter folders" }
  var folderUseCurrent: String { isKorean ? "현재 폴더 선택" : "Use Current Folder" }
  var folderNoSubfolders: String { isKorean ? "하위 폴더가 없습니다." : "No subfolders." }
  var folderInaccessible: String { isKorean ? "접근 불가" : "Inaccessible" }
  var folderTruncated: String {
    isKorean ? "일부 폴더만 표시되었습니다." : "Showing a subset of folders."
  }

  var trustConfirmTitle: String { isKorean ? "폴더 작업 권한 확인" : "Allow Folder Access?" }
  func trustConfirmMessage(path: String) -> String {
    isKorean
      ? "'\(path)' 폴더를 이 사령관의 작전 구역으로 연결하시겠습니까?\n\n연결하면 Fleet이 이 폴더에서 작업할 수 있습니다."
      : "Link '\(path)' as a theater for this Commodore?\n\nLinking allows Fleet to work in this folder."
  }
  var trustConfirmAction: String { isKorean ? "허용하고 연결" : "Allow & Link" }

  var modelSection: String { isKorean ? "모델 설정" : "Model Settings" }
  var commodoreModelLabel: String { isKorean ? "사령관 모델" : "Commodore Model" }
  var commodoreModelHint: String {
    isKorean ? "다음 턴부터 적용됩니다." : "Applies starting from the next turn."
  }
  var commanderModelLabel: String { isKorean ? "지휘관 모델" : "Commander Model" }
  var commanderModelHint: String {
    isKorean
      ? "사령관이 만드는 목표의 기본 지휘관 모델입니다."
      : "Default Commander model for objectives created by this Commodore."
  }
  var defaultTag: String { isKorean ? "기본값" : "Default" }
  var routingLabel: String { isKorean ? "라우팅" : "Routing" }
  var useDefaultModel: String { isKorean ? "기본값 사용" : "Use Default" }
  var routingHint: String { isKorean ? "라우팅 풀에서 적절한 모델을 골라요" : "Picks a suitable model from the routing pool" }

  // Console `commodore.intel.*`
  func recommended(_ effort: String, only: Bool) -> String {
    let word = ModelNames.effort(effort)
    if isKorean { return only ? "\(word) 추천" : "\(word)부터 추천" }
    return only ? "\(word) pick" : "\(word)+ pick"
  }
  func effortLevels(_ count: Int) -> String {
    if count == 0 { return isKorean ? "강도 설정 없음" : "No effort" }
    return isKorean ? "지원 \(count)단계" : "\(count) levels"
  }
  func scoreReadout(_ row: ProfileModelRow, effort: String, threshold: Double) -> String {
    let pick = row.recommendedEffort(threshold: threshold).map(ModelNames.effort)
    guard row.chips.contains(where: { $0.intelligence != nil }) else {
      return isKorean ? "점수 공개 전인 모델이에요." : "Score pending for this model."
    }
    guard let score = row.chips.first(where: { $0.effort == effort })?.intelligence else {
      let word = ModelNames.effort(effort)
      let head = isKorean ? "\(word)는 점수 공개 전이에요." : "\(word): score pending."
      return head + (pick.map { isKorean ? " \($0)부터 추천해요." : " Recommended from \($0)." } ?? "")
    }
    let head = isKorean ? "지능 \(Int(score.rounded()))" : "Intelligence \(Int(score.rounded()))"
    if score >= threshold { return head + (isKorean ? " · 추천 강도예요" : " · recommended") }
    return head + (pick.map { isKorean ? " · \($0)부터 추천해요" : " · recommended from \($0)" } ?? "")
  }
  func poolSummary(_ guide: ProfileModelGuide) -> String? {
    guard let threshold = guide.threshold(.commander) else { return nil }
    let pool = guide.pool
    if pool.total == 0 { return isKorean ? "라우팅 풀에 모델을 담아 보세요." : "Add models to the Routing Pool." }
    let waiting = pool.resting > 0 ? [isKorean ? "대기 중인 모델 \(pool.resting)" : "\(pool.resting) waiting"] : []
    if pool.ready.isEmpty {
      let level = Int(threshold.rounded())
      return ([isKorean ? "지휘관에는 지능 \(level) 이상을 추천해요" : "Intelligence \(level)+ is recommended for commanders"] + waiting)
        .joined(separator: " · ")
    }
    let head = isKorean ? "풀 \(pool.total)개 중 추천 모델 \(pool.ready.count)" : "\(pool.ready.count) of \(pool.total) pool models recommended"
    let names = pool.ready.map { "\($0.name) \(ModelNames.effort($0.effort))" + (isKorean ? "부터" : "+") }
    return ([head] + names + waiting).joined(separator: " · ")
  }
  var effortLabel: String { isKorean ? "추론 강도" : "Effort" }
  var speedLabel: String { isKorean ? "속도" : "Speed" }
  var speedStandard: String { isKorean ? "일반" : "Standard" }
  var speedFast: String { isKorean ? "Fast" : "Fast" }
  var speedUltrafast: String { isKorean ? "Ultrafast" : "Ultrafast" }
  var rosterEmpty: String {
    isKorean ? "사용 가능한 모델 로스터가 없습니다." : "No models available in roster."
  }

  var dangerSection: String { isKorean ? "위험 구역" : "Danger Zone" }

  // Console `commodore.delete.*`
  var deleteCommodore: String { isKorean ? "사령관 삭제" : "Delete Commodore" }
  func deleteQuestion(_ name: String) -> String {
    isKorean ? "‘\(name)’ 사령관을 삭제할까요?" : "Delete the Commodore “\(name)”?"
  }
  var deleteLead: String {
    isKorean ? "이 사령관에 딸린 목표와 기록, 설정을 모두 지워요." : "This deletes every objective, log and setting that belongs to this Commodore."
  }
  var deleteIrreversible: String { isKorean ? "되돌릴 수 없어요." : "This can't be undone." }
  var deletePreviewLoading: String { isKorean ? "영향을 계산하는 중…" : "Checking what will be deleted…" }
  var deletePreviewFailed: String { isKorean ? "삭제 영향을 불러오지 못했어요." : "Couldn't load what will be deleted." }
  var deleteFailed: String { isKorean ? "사령관을 삭제하지 못했어요. 다시 시도해 주세요." : "Couldn't delete the Commodore. Try again." }
  var deleteRenamed: String { isKorean ? "사령관 이름이 바뀌었어요. 새 이름을 입력해 주세요." : "The Commodore was renamed. Type the new name." }
  var deleteInProgress: String { isKorean ? "다른 창에서 이 사령관을 삭제하고 있어요." : "This Commodore is being deleted in another window." }
  var deleteNext: String { isKorean ? "계속" : "Continue" }
  var deleteBack: String { isKorean ? "뒤로" : "Back" }
  var deletes: String { isKorean ? "지워지는 것" : "Deleted" }
  var keeps: String { isKorean ? "남는 것" : "Kept" }

  func deleteWarnings(_ preview: ProfileDeletePreview) -> [String] {
    var lines: [String] = []
    if preview.activeTurn { lines.append(isKorean ? "사령관이 지금 하던 턴을 멈춰요." : "The Commodore's current turn will stop.") }
    if preview.runningSessions > 0 {
      lines.append(isKorean ? "실행 중인 세션 \(preview.runningSessions)개를 멈춰요." : "Running sessions to stop: \(preview.runningSessions).")
    }
    if preview.legacyWarning {
      lines.append(isKorean
        ? "옛 목표 원본이 남아 있어 같은 작전 구역을 쓰는 사령관이 다시 가져올 수 있어요."
        : "Old objective sources remain, so a Commodore using the same Theater may bring them back.")
    }
    return lines
  }

  func deleteSize(_ preview: ProfileDeletePreview) -> String? {
    guard preview.diskBytes > 0 else { return nil }
    let size = ByteCountFormatter.string(fromByteCount: preview.diskBytes, countStyle: .file)
    return preview.diskBytesTruncated ? (isKorean ? "\(size) 이상" : "\(size)+") : size
  }

  func deleteImpact(_ preview: ProfileDeletePreview) -> [String] {
    var lines: [String] = []
    if preview.objectivesTotal > 0 {
      var parts = [isKorean ? "목표 \(preview.objectivesTotal)개" : "Objectives: \(preview.objectivesTotal)"]
      if preview.objectivesActive > 0 { parts.append(isKorean ? "진행 중 \(preview.objectivesActive)" : "\(preview.objectivesActive) in progress") }
      if preview.objectivesArchived > 0 { parts.append(isKorean ? "보관 \(preview.objectivesArchived)" : "\(preview.objectivesArchived) archived") }
      lines.append(parts.joined(separator: " · "))
      lines.append(isKorean ? "목표의 Claude 대화 기록" : "Claude conversation logs of these objectives")
    }
    lines.append(isKorean ? "사령관 대화 기록 · 설명 · 설정" : "Commodore log · description · settings")
    if preview.memoryEntries > 0 { lines.append(isKorean ? "기억 \(preview.memoryEntries)개" : "Memories: \(preview.memoryEntries)") }
    return lines
  }

  func deleteKept(_ preview: ProfileDeletePreview) -> [String] {
    var lines = [isKorean
      ? "작전 구역 폴더와 파일, 목표가 만든 worktree·branch·PR은 그대로 남아요."
      : "Theater folders and files, and the worktrees, branches and PRs that objectives created, stay as they are."]
    if !preview.theaterLabels.isEmpty {
      let list = preview.theaterLabels.prefix(3).joined(separator: ", ")
      let more = preview.theaterLabels.count - 3
      lines.append((isKorean ? "작전 구역: \(list)" : "Theaters: \(list)") + (more > 0 ? (isKorean ? " 외 \(more)개" : " and \(more) more") : ""))
    }
    return lines
  }

  func deleteConfirmPrompt(_ alias: String) -> String {
    isKorean ? "삭제하려면 사령관 이름 \(alias)을(를) 그대로 입력해 주세요." : "To delete, type the Commodore's name \(alias) exactly."
  }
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
