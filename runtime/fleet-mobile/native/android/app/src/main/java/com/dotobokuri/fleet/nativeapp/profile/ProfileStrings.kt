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
  val folderUseCurrent: String get() = if (isKorean) "현재 폴더 선택" else "Use Current Folder"
  val folderNoSubfolders: String get() = if (isKorean) "하위 폴더가 없습니다." else "No subfolders."
  val folderInaccessible: String get() = if (isKorean) "접근 불가" else "Inaccessible"
  val folderTruncated: String get() = if (isKorean) "일부 폴더만 표시되었습니다." else "Showing a subset of folders."

  val trustConfirmTitle: String get() = if (isKorean) "폴더 신뢰 확인" else "Confirm Folder Trust"
  fun trustConfirmMessage(path: String): String =
    if (isKorean) {
      "'$path' 폴더를 신뢰하고 이 사령관의 작전 구역으로 연결하시겠습니까?\n\n연결 시 Claude Code가 해당 프로젝트의 설정·도구를 신뢰하도록 동의(claudeTrustConsent)합니다."
    } else {
      "Trust '$path' and link it as a theater for this Commodore?\n\nLinking confirms Claude Code project trust consent for this folder."
    }
  val trustConfirmAction: String get() = if (isKorean) "신뢰하고 연결" else "Trust & Link"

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
  val routingLabel: String get() = if (isKorean) "AI Gateway 자동 라우팅" else "AI Gateway Routing"
  val useDefaultModel: String get() = if (isKorean) "기본값 사용" else "Use Default"
  val useAutoRouting: String get() = if (isKorean) "자동 라우팅 사용" else "Use Auto Routing"
  val effortLabel: String get() = if (isKorean) "추론 강도" else "Effort"
  val speedLabel: String get() = if (isKorean) "속도" else "Speed"
  val speedStandard: String get() = if (isKorean) "일반" else "Standard"
  val speedFast: String get() = "Fast"
  val speedUltrafast: String get() = "Ultrafast"
  val rosterEmpty: String get() = if (isKorean) "사용 가능한 모델 로스터가 없습니다." else "No models available in roster."

  val sessionSection: String get() = if (isKorean) "세션 설정" else "Session Settings"
  val autoMemoryLabel: String get() = if (isKorean) "Claude Code 자동 기억" else "Claude Code Auto Memory"
  val autoMemoryOnHint: String
    get() = if (isKorean) {
      "앞으로 생성되는 지휘관 세션에 자동 기억을 켭니다."
    } else {
      "Future Commander sessions inherit auto memory enabled."
    }
  val autoMemoryOffHint: String
    get() = if (isKorean) {
      "앞으로 생성되는 지휘관 세션에 자동 기억을 끕니다."
    } else {
      "Future Commander sessions inherit auto memory disabled."
    }

  val dangerSection: String get() = if (isKorean) "위험 구역" else "Danger Zone"
  val deleteCommodore: String get() = if (isKorean) "사령관 삭제" else "Delete Commodore"
  val deleteTitle: String get() = if (isKorean) "사령관 영구 삭제" else "Permanently Delete Commodore"
  val deletePreviewLoading: String get() = if (isKorean) "삭제 영향 확인 중…" else "Checking deletion impact…"
  val deletePreservesTheaters: String
    get() = if (isKorean) {
      "연결된 작전 구역 폴더와 파일은 보존됩니다. 사령관 기록·기억·소유 목표는 영구 삭제됩니다."
    } else {
      "Linked theater folders on disk are preserved. Commodore history, memory, and owned objectives are permanently deleted."
    }

  fun deleteImpactSummary(preview: ProfileDeletePreview): String {
    val size = formatBytes(preview.diskBytes)
    val sizeLabel = if (preview.diskBytesTruncated) "$size+" else size
    return if (isKorean) {
      "목표 ${preview.objectivesTotal}개(진행 ${preview.objectivesActive} · 보관 ${preview.objectivesArchived}), 실행 세션 ${preview.runningSessions}개, 기억 ${preview.memoryEntries}개, 데이터 $sizeLabel"
    } else {
      "${preview.objectivesTotal} objectives (${preview.objectivesActive} active, ${preview.objectivesArchived} archived), ${preview.runningSessions} running sessions, ${preview.memoryEntries} memories, $sizeLabel"
    }
  }

  val deleteActiveTurnWarning: String
    get() = if (isKorean) {
      "현재 사령관 턴이 실행 중입니다. 삭제하면 진행 중인 작업이 중단됩니다."
    } else {
      "A turn is currently running and will be interrupted."
    }
  val deleteLegacyWarning: String
    get() = if (isKorean) "레거시 데이터 경로가 포함되어 있습니다." else "Includes legacy data paths."

  fun deleteConfirmPrompt(alias: String): String =
    if (isKorean) {
      "계속하려면 사령관 이름 '$alias'을(를) 정확히 입력하세요."
    } else {
      "Type '$alias' exactly to confirm deletion."
    }

  val deleteConfirmButton: String get() = if (isKorean) "영구 삭제" else "Delete Permanently"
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
