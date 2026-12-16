package com.dotobokuri.fleet.nativeapp.ui.home

import com.dotobokuri.fleet.nativeapp.memory.MemoryStatusFilter

/**
 * Copy of the commodore network, word for word from the 6272638ac keys `commodore.edge.network`,
 * `commodore.map.*`, `commodore.description.*`, `commodore.tasks.goals`, `commodore.drawer.session` and
 * `commodore.meta.handled`. Memory wording (branches, why/how, sources, review draft) comes from
 * [com.dotobokuri.fleet.nativeapp.memory.MemoryStrings].
 */
internal class CommodoreMapStrings(val korean: Boolean) {
  private fun t(ko: String, en: String) = if (korean) ko else en

  /** The detail row and section title ("신경망" / "Network"). */
  val network get() = t("신경망", "Network")
  val title get() = t("사령관 지도", "Commodore map")
  val closePanel get() = t("상세 닫기", "Close details")
  val loading get() = t("지도를 불러오는 중…", "Loading the map…")
  val retry get() = t("다시 시도", "Try again")
  val search get() = t("기억 찾기", "Search memory")
  val clearSearch get() = t("검색 지우기", "Clear search")
  fun matches(n: Int) = t("${n}개 일치", "$n matches")
  val noMatch get() = t("맞는 점이 없어요.", "No nodes match.")
  val fit get() = t("맞춤 보기", "Fit view")
  /** TalkBack actions on the stage, standing in for pinch (no old key; the web had wheel and pinch only). */
  val zoomIn get() = t("확대", "Zoom in")
  val zoomOut get() = t("축소", "Zoom out")
  val empty get() = t("그릴 것이 아직 없어요.", "Nothing to draw yet.")
  val objectiveMemories get() = t("이 목표를 함께 가리키는 기억", "Memories sharing this objective")
  val topicEntries get() = t("이 주제의 항목", "Entries in this topic")
  val chips get() = t("보이는 것 고르기", "Choose what to show")
  val chipLink get() = t("명시 링크", "Explicit links")
  val goals get() = t("목표", "Goals")
  val legendTitle get() = t("읽는 법", "How to read")
  val legendCore get() = t("핵: 사령관 자신", "Core: the Commodore itself")
  val legendDescription get() = t("설명: 사령관이 맡은 역할과 기준", "Description: what this Commodore is responsible for")
  val legendEntry get() = t("기억 항목. 연결이 많을수록 큼", "Memory entries — more links, bigger dot")
  val legendObjective get() = t("목표: 기억의 출처", "Objectives: where memories come from")
  val legendLink get() = t("명시 링크(연결된 기억)", "Explicit links (connected memories)")
  val legendShared get() = t("같은 목표에서 나옴", "From the same objective")
  val legendFresh get() = t("최근 7일 안에 갱신", "Updated in the last 7 days")
  val legendStale get() = t("다시 확인할 때(30일 넘게 검증 안 함)", "Due for a check (unverified for 30+ days)")
  val statMemory get() = t("기억", "Memories")
  val statObjectives get() = t("출처 목표", "Source objectives")
  val statLinks get() = t("명시 링크", "Explicit links")
  val statStale get() = t("확인할 때", "To verify")
  val statFresh get() = t("최근 7일", "Last 7 days")
  val statRev get() = t("설명 개정", "Description revs")
  val statTopics get() = t("주제", "Topics")
  val filterClear get() = t("필터 해제", "Clear filter")
  val filterEmpty get() = t("이 상태에 맞는 기억이 없어요.", "No memories match this status filter.")
  val searchResults get() = t("검색 결과", "Search results")
  fun searchBack(n: Int) = t("검색 ($n)", "Search ($n)")
  val byBranch get() = t("갈래별 기억", "Memories by branch")
  val tour get() = t("둘러보기", "Take the tour")
  val tourHover get() = t("점에 올리면 이어진 것만 밝아집니다.", "Hover a dot to light up only its connections.")
  val tourSelect get() = t("누르면 여기에 기억 내용이 열립니다.", "Select a dot to read its memory here.")
  val tourChips get() = t(
    "칩을 고르면 그 갈래·목표·링크만 보입니다. 아무것도 고르지 않으면 전부 보입니다.",
    "Pick chips to show only those branches, objectives or links. Pick none to see everything.",
  )
  val detailFresh get() = t("최근 갱신", "Recently updated")
  val openObjective get() = t("목표 상세 열기", "Open objective details")
  fun objectiveLead(n: Int) = if (n == 1) {
    t("이 목표에서 나온 기억 1개.", "1 memory from this objective.")
  } else {
    t("이 목표에서 나온 기억 ${n}개. 같은 목표를 가리키는 기억끼리 시냅스로 이어집니다.", "$n memories from this objective, linked where they share it.")
  }
  val descNote get() = t("설명이 바뀔 때마다 개정이 오르고 이 가지에 빛이 흐릅니다.", "Each edit bumps the revision and lights up this branch.")
  fun sharedMore(n: Int) = t("나머지 ${n}개 모두 보기", "Show $n more")
  val sharedLess get() = t("간략히 보기", "Show fewer")
  val descriptionLabel get() = t("설명", "Description")
  val descriptionPlaceholder get() = t("이 사령관이 맡은 일과 먼저 할 일을 적어 주세요", "What this Commodore is responsible for, and what comes first")
  fun descriptionRev(rev: Int, time: String) = t("개정 $rev · $time", "revision $rev · $time")
  fun session(n: Int) = t("세션 $n", "session $n")
  fun handled(n: Int) = t("처리 $n", "handled $n")
  fun status(filter: MemoryStatusFilter) = if (filter == MemoryStatusFilter.STALE) statStale else statFresh
}
