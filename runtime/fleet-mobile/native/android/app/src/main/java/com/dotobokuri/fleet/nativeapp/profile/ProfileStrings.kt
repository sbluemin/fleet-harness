package com.dotobokuri.fleet.nativeapp.profile

import java.util.Locale

internal class ProfileStrings(languageCode: String? = null) {
  val isKorean: Boolean = (languageCode ?: Locale.getDefault().language)
    .lowercase(Locale.US)
    .startsWith("ko")

  val languageParam: String get() = if (isKorean) "ko" else "en"

  val title: String get() = if (isKorean) "사령관 프로필" else "Commodore Profile"
  val loading: String get() = if (isKorean) "프로필 불러오는 중…" else "Loading profile…"
  val retry: String get() = if (isKorean) "다시 시도" else "Retry"
  val save: String get() = if (isKorean) "저장" else "Save"
  val cancel: String get() = if (isKorean) "취소" else "Cancel"
  val close: String get() = if (isKorean) "닫기" else "Close"
  val refresh: String get() = if (isKorean) "새로고침" else "Refresh"

  val editName: String get() = if (isKorean) "이름 편집" else "Edit Name"
  val clearName: String get() = if (isKorean) "이름 비우기" else "Clear Name"
  val nameFieldPlaceholder: String get() = if (isKorean) "사령관 별칭" else "Commodore alias"
  val nameEditHint: String
    get() = if (isKorean) {
      "비워 두면 연결된 작전 구역 이름이나 기본 이름이 표시됩니다."
    } else {
      "Leave empty to use the linked theater or default name."
    }

  val statusTurn: String get() = if (isKorean) "응답 중" else "Working"
  val statusRetrying: String get() = if (isKorean) "재시도 대기" else "Retrying"
  val statusError: String get() = if (isKorean) "오류" else "Error"
  val statusAutonomous: String get() = if (isKorean) "자율 운영" else "Autonomous"
  val statusInactive: String get() = if (isKorean) "대기" else "Inactive"
  val boardUnavailable: String get() = if (isKorean) "보드 연결 불가" else "Board unavailable"

  fun usageLine(session: Int, costUsd: Double, actions: Int): String {
    val cost = String.format(Locale.US, "$%.2f", costUsd)
    return if (isKorean) {
      "세션 $session · $cost · 처리 ${actions}건"
    } else {
      "Session $session · $cost · $actions actions"
    }
  }

  val descriptionSection: String get() = if (isKorean) "사령관 설명" else "Description"
  val descriptionPlaceholder: String
    get() = if (isKorean) {
      "사령관이 맡은 역할, 기준, 참고 사항을 적어 두세요."
    } else {
      "Describe this Commodore's role, guidelines, and standing context."
    }

  fun descriptionFooter(rev: Int, count: Int, max: Int): String =
    if (isKorean) "리비전 $rev · $count/${max}자" else "Rev $rev · $count/$max chars"

  val savedNotice: String get() = if (isKorean) "저장되었습니다." else "Saved."

  val theatersSection: String get() = if (isKorean) "연결된 작전 구역" else "Theaters"
  val theatersEmpty: String get() = if (isKorean) "연결된 작전 구역이 없습니다." else "No theaters linked."
  val theatersHint: String
    get() = if (isKorean) {
      "연결한 폴더는 이 사령관과 목표의 작업 구역으로 사용됩니다."
    } else {
      "Linked folders are used as working theaters for this Commodore."
    }
  val theaterMissing: String get() = if (isKorean) "경로 없음" else "Missing"
  val addTheater: String get() = if (isKorean) "작전 구역 연결" else "Link Theater"
  val removeTheater: String get() = if (isKorean) "연결 해제" else "Remove"
  val removeTheaterTitle: String get() = if (isKorean) "작전 구역 연결 해제" else "Remove Theater"
  fun removeTheaterMessage(label: String): String =
    if (isKorean) {
      "'$label'을(를) 이 사령관의 작전 구역 목록에서 제거합니다. 디스크의 파일은 삭제되지 않습니다."
    } else {
      "Remove '$label' from this Commodore's theaters. Files on disk are not deleted."
    }

  val folderBrowserTitle: String get() = if (isKorean) "작전 구역 폴더 선택" else "Choose Theater Folder"
  val folderUp: String get() = if (isKorean) "상위 폴더" else "Parent Folder"
  val folderFilterPlaceholder: String get() = if (isKorean) "폴더 검색" else "Filter folders"
  val folderEnterPath: String get() = if (isKorean) "경로 입력" else "Enter path"
  val folderPathPlaceholder: String get() = if (isKorean) "/workspace/project" else "/workspace/project"
  val folderGo: String get() = if (isKorean) "이동" else "Go"
  val folderUseCurrent: String get() = if (isKorean) "현재 폴더 선택" else "Use Current Folder"
  val folderNoSubfolders: String get() = if (isKorean) "하위 폴더가 없습니다." else "No subfolders."
  val folderInaccessible: String get() = if (isKorean) "접근 불가" else "Inaccessible"
  val folderTruncated: String get() = if (isKorean) "일부 폴더만 표시되었습니다." else "Showing a subset of folders."

  val trustConfirmTitle: String get() = if (isKorean) "폴더 작업 권한 확인" else "Allow Folder Access?"
  fun trustConfirmMessage(path: String): String =
    if (isKorean) {
      "'$path' 폴더를 이 사령관의 작전 구역으로 연결하시겠습니까?\n\n연결하면 Fleet이 이 폴더에서 작업할 수 있습니다."
    } else {
      "Link '$path' as a theater for this Commodore?\n\nLinking allows Fleet to work in this folder."
    }
  val trustConfirmAction: String get() = if (isKorean) "허용하고 연결" else "Allow & Link"

  val modelSection: String get() = if (isKorean) "모델 설정" else "Model Settings"
  val commodoreModelLabel: String get() = if (isKorean) "사령관 모델" else "Commodore Model"
  val commodoreModelHint: String get() = if (isKorean) "다음 턴부터 적용됩니다." else "Applies starting from the next turn."
  val commanderModelLabel: String get() = if (isKorean) "목표 지휘관 모델" else "Objective Commander Model"
  val commanderModelHint: String
    get() = if (isKorean) {
      "사령관이 만드는 목표의 기본 지휘관 모델입니다."
    } else {
      "Default Commander model for objectives created by this Commodore."
    }
  val defaultTag: String get() = if (isKorean) "기본값" else "Default"
  val routingLabel: String get() = if (isKorean) "라우팅" else "Routing"
  val routingHint: String get() = if (isKorean) "라우팅 풀에서 적절한 모델을 골라요" else "Picks a suitable model from the routing pool"
  val useDefaultModel: String get() = if (isKorean) "기본값 사용" else "Use default"
  val useAutoRouting: String get() = if (isKorean) "라우팅" else "Routing"
  val effortLabel: String get() = if (isKorean) "추론 강도" else "Effort"
  val speedLabel: String get() = if (isKorean) "속도" else "Speed"
  val speedStandard: String get() = if (isKorean) "일반" else "Standard"
  val speedFast: String get() = "Fast"
  val speedUltrafast: String get() = "Ultrafast"
  val rosterEmpty: String get() = if (isKorean) "사용 가능한 모델 로스터가 없습니다." else "No models available in roster."

  fun intelRecFrom(effort: String): String =
    if (isKorean) "${effort}부터 추천" else "$effort+ pick"
  fun intelRecOnly(effort: String): String =
    if (isKorean) "$effort 추천" else "$effort pick"
  fun intelSupportLevels(n: Int): String =
    if (isKorean) "지원 ${n}단계" else "$n levels"
  val intelNoEffort: String get() = if (isKorean) "강도 설정 없음" else "No effort"
  fun intelFromShort(effort: String): String =
    if (isKorean) "${effort}부터" else "$effort+"
  fun intelScoreOk(score: Int): String =
    if (isKorean) "지능 $score · 추천 강도예요" else "Intelligence $score · recommended"
  fun intelScoreBelow(score: Int, recEffort: String): String =
    if (isKorean) "지능 $score · ${recEffort}부터 추천해요" else "Intelligence $score · recommended from $recEffort"
  fun intelScorePlain(score: Int): String =
    if (isKorean) "지능 $score" else "Intelligence $score"
  fun intelJudgeSome(recommendedCount: Int, total: Int): String =
    if (isKorean) "풀 ${total}개 중 추천 모델 $recommendedCount" else "$recommendedCount of $total pool models recommended"
  fun intelJudgeWaiting(waiting: Int): String =
    if (isKorean) "대기 중인 모델 $waiting" else "$waiting waiting"
  fun intelJudgeNone(threshold: Int): String =
    if (isKorean) "지휘관에는 지능 ${threshold} 이상을 추천해요" else "Intelligence $threshold+ is recommended for commanders"
  val intelJudgeEmpty: String get() = if (isKorean) "라우팅 풀에 모델을 담아 보세요." else "Add models to the Routing Pool."

  val dangerSection: String get() = if (isKorean) "위험 구역" else "Danger Zone"
  val deleteCommodore: String get() = if (isKorean) "사령관 삭제" else "Delete commodore"
  val deleteTitle: String get() = if (isKorean) "사령관 삭제" else "Delete Commodore"
  fun deleteQuestion(name: String): String =
    if (isKorean) "‘$name’ 사령관을 삭제할까요?" else "Delete the Commodore “$name”?"
  val deleteLead: String get() = if (isKorean) "이 사령관에 딸린 목표와 기록, 설정을 모두 지워요." else "This deletes every objective, log and setting that belongs to this Commodore."
  val deleteIrreversible: String get() = if (isKorean) "되돌릴 수 없어요." else "This can't be undone."
  val deleteDeletesHeading: String get() = if (isKorean) "지워지는 것" else "Deleted"
  val deleteKeepsHeading: String get() = if (isKorean) "남는 것" else "Kept"
  val deleteCoreRow: String get() = if (isKorean) "사령관 대화 기록 · 설명 · 설정" else "Commodore log · description · settings"
  val deleteClaudeLogsRow: String get() = if (isKorean) "목표의 Claude 대화 기록" else "Claude conversation logs of these objectives"
  fun deleteObjectivesRow(n: Int): String = if (isKorean) "목표 ${n}개" else "Objectives: $n"
  fun deleteObjectivesActive(n: Int): String = if (isKorean) "진행 중 $n" else "$n in progress"
  fun deleteObjectivesArchived(n: Int): String = if (isKorean) "보관 $n" else "$n archived"
  fun deleteMemoryRow(n: Int): String = if (isKorean) "기억 ${n}개" else "Memories: $n"
  fun deleteRunningSessionsWarning(n: Int): String =
    if (isKorean) "실행 중인 세션 ${n}개를 멈춰요." else "Running sessions to stop: $n."
  val deleteKeepLine: String get() = if (isKorean) "작전 구역 폴더와 파일, 목표가 만든 worktree·branch·PR은 그대로 남아요." else "Theater folders and files, and the worktrees, branches and PRs that objectives created, stay as they are."
  fun deleteKeepTheaters(labels: List<String>): String {
    val head = labels.take(3).joinToString(", ")
    return if (labels.size > 3) {
      if (isKorean) "작전 구역: $head 외 ${labels.size - 3}개" else "Theaters: $head and ${labels.size - 3} more"
    } else {
      if (isKorean) "작전 구역: $head" else "Theaters: $head"
    }
  }
  val deleteNext: String get() = if (isKorean) "계속" else "Continue"
  val deleteBack: String get() = if (isKorean) "뒤로" else "Back"
  val deleteDeleting: String get() = if (isKorean) "삭제하는 중…" else "Deleting…"
  val deleteRenamed: String get() = if (isKorean) "사령관 이름이 바뀌었어요. 새 이름을 입력해 주세요." else "The Commodore was renamed. Type the new name."
  val deleteInProgress: String get() = if (isKorean) "다른 창에서 이 사령관을 삭제하고 있어요." else "This Commodore is being deleted in another window."
  val deletePreviewLoading: String get() = if (isKorean) "영향을 계산하는 중…" else "Checking what will be deleted…"
  val deletePreservesTheaters: String
    get() = if (isKorean) {
      "연결된 작전 구역 폴더와 파일은 보존됩니다. 사령관 기록·기억·소유 목표는 영구 삭제됩니다."
    } else {
      "Linked theater folders on disk are preserved. Commodore history, memory, and owned objectives are permanently deleted."
    }

  fun deleteImpactSize(preview: ProfileDeletePreview): String {
    val size = formatBytes(preview.diskBytes)
    return if (preview.diskBytesTruncated) {
      if (isKorean) "$size 이상" else "$size+"
    } else size
  }

  fun deleteImpactSummary(preview: ProfileDeletePreview): String {
    val sizeLabel = deleteImpactSize(preview)
    return if (isKorean) {
      "목표 ${preview.objectivesTotal}개(진행 ${preview.objectivesActive} · 보관 ${preview.objectivesArchived}), 실행 세션 ${preview.runningSessions}개, 기억 ${preview.memoryEntries}개, 데이터 $sizeLabel"
    } else {
      "${preview.objectivesTotal} objectives (${preview.objectivesActive} active, ${preview.objectivesArchived} archived), ${preview.runningSessions} running sessions, ${preview.memoryEntries} memories, $sizeLabel"
    }
  }

  val deleteActiveTurnWarning: String
    get() = if (isKorean) {
      "사령관이 지금 하던 턴을 멈춰요."
    } else {
      "The Commodore's current turn will stop."
    }
  val deleteLegacyWarning: String
    get() = if (isKorean) {
      "옛 목표 원본이 남아 있어 같은 작전 구역을 쓰는 사령관이 다시 가져올 수 있어요."
    } else {
      "Old objective sources remain, so a Commodore using the same Theater may bring them back."
    }

  fun deleteConfirmPrompt(alias: String): String =
    if (isKorean) {
      "삭제하려면 사령관 이름 ‘$alias’을(를) 그대로 입력해 주세요."
    } else {
      "To delete, type the Commodore's name “$alias” exactly."
    }

  val deleteConfirmButton: String get() = if (isKorean) "사령관 삭제" else "Delete Commodore"
  val deletedBanner: String get() = if (isKorean) "사령관이 삭제되었습니다." else "Commodore has been deleted."

  fun errorMessage(error: Throwable): String {
    val apiError = error as? ProfileApiException
    if (apiError != null) {
      return when (apiError.serverCode) {
        "claude_trust_invalid_config" ->
          if (isKorean) "Claude 설정 파일이 손상되어 폴더 신뢰를 기록할 수 없습니다."
          else "Claude configuration is invalid and folder trust could not be recorded."
        "claude_trust_lock_busy" ->
          if (isKorean) "다른 작업이 Claude 설정을 수정 중입니다. 잠시 후 다시 시도하세요."
          else "Claude configuration is locked by another process. Please retry."
        "invalid_folder_grant", "invalid_folder", "invalid_path" ->
          if (isKorean) "유효하지 않은 폴더 경로이거나 권한이 만료되었습니다."
          else "Invalid folder path or expired folder grant."
        "forbidden" ->
          if (isKorean) "해당 폴더에 접근할 권한이 없습니다." else "Access to this folder is forbidden."
        "unknown_commodore", "theater_unavailable" ->
          if (isKorean) "사령관을 찾을 수 없습니다." else "Commodore not found."
        "commodore_unavailable" ->
          if (isKorean) "사령관 기능을 사용할 수 없습니다." else "Commodore service unavailable."
        "model_not_in_roster" ->
          if (isKorean) "선택한 모델이 현재 로스터에 없습니다." else "Selected model is not in the roster."
        else ->
          if (isKorean) "요청 실패 (${apiError.serverCode})" else "Request failed (${apiError.serverCode})"
      }
    }
    return if (isKorean) "요청을 처리하지 못했습니다." else "Could not complete request."
  }

  private fun formatBytes(bytes: Long): String {
    if (bytes < 1024L) return "${bytes} B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024.0) return String.format(Locale.US, "%.1f MB", mb)
    val gb = mb / 1024.0
    return String.format(Locale.US, "%.2f GB", gb)
  }
}
