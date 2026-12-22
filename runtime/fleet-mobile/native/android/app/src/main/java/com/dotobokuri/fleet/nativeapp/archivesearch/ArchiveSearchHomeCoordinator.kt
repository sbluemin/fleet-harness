package com.dotobokuri.fleet.nativeapp.archivesearch

import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceDirectoryState
import kotlinx.coroutines.flow.StateFlow
import java.util.UUID

sealed interface ArchiveSearchHostRoute {
  data class UnifiedSearch(val returnTarget: SearchReturnTarget) : ArchiveSearchHostRoute
  data class Archive(val returnTarget: SearchReturnTarget) : ArchiveSearchHostRoute
  data class ArchiveSearch(val archiveReturnTarget: SearchReturnTarget) : ArchiveSearchHostRoute
  data class CommodoreArchivedFinished(
    val commodoreId: String,
    val returnTarget: SearchReturnTarget,
  ) : ArchiveSearchHostRoute
  data class FreshObjectiveDetail(val commodoreId: String, val objectiveId: String) : ArchiveSearchHostRoute
  data class StartedObjectiveDetail(val commodoreId: String, val objectiveId: String) : ArchiveSearchHostRoute
  data class ArchivedFinishedDetail(
    val commodoreId: String,
    val objectiveId: String,
    val returnToFinishedSection: Boolean = false,
    val sectionReturnTarget: SearchReturnTarget = SearchReturnTarget.HOME,
  ) : ArchiveSearchHostRoute
}

/** Unique instance wrapper so two visits to the same route value are never conflated. */
internal data class ActiveArchiveSearchRoute(
  val instanceId: Long,
  val route: ArchiveSearchHostRoute,
)

/** Thin entry boundary exposed to Home and More without owning More's entry adapter or split selection. */
interface ArchiveSearchHomeEntry {
  fun openUnifiedSearch(returnTarget: SearchReturnTarget)
  fun openArchive(returnTarget: SearchReturnTarget)
  fun openArchiveSearch(archiveReturnTarget: SearchReturnTarget)
  fun openArchivedFinishedSection(commodoreId: String, returnTarget: SearchReturnTarget)
  fun dismiss()
}

internal class ActiveArchiveSearchVisit(
  val token: ArchiveSearchVisitToken,
  val boundCallbacks: ArchiveSearchNavigationCallbacks,
)

internal class ArchiveSearchHomeCoordinator(
  val controller: ArchiveSearchStateController,
  private val taskForceState: StateFlow<TaskForceDirectoryState>?,
  private val login: ArchiveAuthorityContext.Identity,
  private val verified: (String?) -> Boolean,
  private val onOpenCommodoreConversation: (commodoreId: String, initialTheaterId: String?) -> Unit,
  private val onReturnToDeparture: (SearchReturnTarget) -> Unit,
  private val onExitDestination: () -> Unit,
  private val onClearReturnTarget: () -> Unit,
) : ArchiveSearchHomeEntry {

  private var nextRouteInstanceId: Long = 1L
  private var disposed: Boolean = false
  private var authorityGeneration = controller.captureGeneration()

  private fun authorized(owner: String? = null): Boolean {
    val auth = controller.state.authority ?: return false
    return !disposed && auth.identity == login && auth.canReadSensitiveData &&
      (owner == null || auth.ownsCommodore(owner)) && verified(owner)
  }

  var activeRoute: ActiveArchiveSearchRoute? = null
    private set

  val route: ArchiveSearchHostRoute?
    get() = activeRoute?.route

  var activeVisit: ActiveArchiveSearchVisit? = null
    private set

  private val routeListeners = LinkedHashSet<(ActiveArchiveSearchRoute?) -> Unit>()

  private val detachControllerListener: () -> Unit = controller.addListener { state ->
    val generation = controller.captureGeneration()
    val changed = authorityGeneration != generation
    authorityGeneration = generation
    val owner = routeOwnerId(route)
    val auth = state.authority
    if (changed || auth == null || auth.identity != login || !auth.canReadSensitiveData ||
      (owner != null && !auth.ownsCommodore(owner))
    ) dismiss()
  }

  fun addRouteListener(listener: (ActiveArchiveSearchRoute?) -> Unit): () -> Unit {
    if (disposed) {
      listener(null)
      return {}
    }
    routeListeners.add(listener)
    listener(activeRoute)
    return { routeListeners.remove(listener) }
  }

  private fun setRoute(next: ArchiveSearchHostRoute?) {
    val wrapped = next?.let { ActiveArchiveSearchRoute(nextRouteInstanceId++, it) }
    if (activeRoute != wrapped) {
      activeRoute = wrapped
      for (listener in routeListeners.toList()) {
        listener(wrapped)
      }
    }
  }

  override fun openUnifiedSearch(returnTarget: SearchReturnTarget) {
    startVisit(
      surface = ArchiveSearchVisitSurface.UNIFIED_SEARCH,
      returnTarget = returnTarget,
      targetRoute = ArchiveSearchHostRoute.UnifiedSearch(returnTarget),
    )
  }

  override fun openArchive(returnTarget: SearchReturnTarget) {
    startVisit(
      surface = ArchiveSearchVisitSurface.ARCHIVE,
      returnTarget = returnTarget,
      targetRoute = ArchiveSearchHostRoute.Archive(returnTarget),
    )
  }

  override fun openArchiveSearch(archiveReturnTarget: SearchReturnTarget) {
    startVisit(
      surface = ArchiveSearchVisitSurface.ARCHIVE_SEARCH,
      returnTarget = SearchReturnTarget.ARCHIVE,
      targetRoute = ArchiveSearchHostRoute.ArchiveSearch(archiveReturnTarget),
    )
  }

  override fun openArchivedFinishedSection(commodoreId: String, returnTarget: SearchReturnTarget) {
    if (disposed) return
    if (!authorized(commodoreId)) {
      dismiss()
      return
    }
    clearActiveVisit()
    setRoute(ArchiveSearchHostRoute.CommodoreArchivedFinished(commodoreId, returnTarget))
  }

  override fun dismiss() {
    clearActiveVisit()
    setRoute(null)
  }

  /** Permanently retires this coordinator and its entry handle (called on ConnectedHome dispose). */
  fun dispose() {
    if (disposed) return
    disposed = true
    detachControllerListener()
    clearActiveVisit()
    setRoute(null)
    routeListeners.clear()
  }

  // Capture the rendered snapshot and Home handler together. Never look up the
  // source generation at tap time, even if the same ID exists after reconnect.
  fun selectDestination(
    visit: ActiveArchiveSearchVisit,
    displayedDirectory: TaskForceDirectoryState?,
    destination: ArchiveSearchDestination,
    commodores: List<SearchableCommodore>,
    activeObjectives: List<SearchableObjectiveConversation>,
    freshClusters: List<SearchableFreshCluster>,
    openTaskForce: ((String, UUID) -> Boolean)?,
  ): Boolean {
    if (activeVisit !== visit || !controller.isVisitActive(visit.token)) return false
    val owner = when (destination) {
      is ArchiveSearchDestination.TaskForce -> null
      is ArchiveSearchDestination.Commodore -> destination.commodoreId
      is ArchiveSearchDestination.ObjectiveConversation -> destination.commodoreId
      is ArchiveSearchDestination.FreshObjective -> destination.commodoreId
      is ArchiveSearchDestination.ArchivedFinishedDetail -> destination.commodoreId
    }
    if (!authorized(owner)) return false
    if (destination is ArchiveSearchDestination.TaskForce) {
      val id = destination.taskForceId
      val current = taskForceState?.value ?: return false
      if (openTaskForce == null || displayedDirectory?.phase != TaskForceDirectoryState.Phase.READY ||
        current.phase != TaskForceDirectoryState.Phase.READY ||
        displayedDirectory.generation != current.generation || displayedDirectory.visit != current.visit ||
        displayedDirectory.rows.none { it.id == id } || current.rows.none { it.id == id }
      ) return false
      // Consume exactly this visit before the external callback can re-enter.
      clearActiveVisit()
      setRoute(null)
      onClearReturnTarget()
      if (activeRoute != null || !authorized() || taskForceState.value != current) return false
      return openTaskForce(id, displayedDirectory.generation)
    }
    return controller.selectDestination(
      destination = destination,
      expectedGeneration = visit.token.generation,
      currentInput = ArchiveSearchInput(
        commodores = commodores,
        taskForces = emptyList(),
        activeObjectives = activeObjectives,
        freshClusters = freshClusters,
        archiveState = controller.state.archiveState,
      ),
      callbacks = visit.boundCallbacks,
      visitToken = visit.token,
    )
  }

  fun runShortcut(visit: ActiveArchiveSearchVisit, shortcut: SearchShortcut) {
    if (activeVisit !== visit || !controller.isVisitActive(visit.token) || !authorized()) return
    if (shortcut.id != "archive") {
      dismiss()
      onClearReturnTarget()
      if (activeRoute != null || !authorized()) return
    }
    shortcut.run()
  }

  /** Both server hits and restored rows may be absent from the board. Detail resolves live by owner + ID. */
  fun openSearchObjective(visit: ActiveArchiveSearchVisit, owner: String, id: String) {
    if (activeVisit !== visit || !controller.isVisitActive(visit.token) || !authorized(owner)) return
    visit.boundCallbacks.onClearReturnTarget()
    visit.boundCallbacks.onOpenObjectiveConversation(owner, id)
  }

  suspend fun restoreBatchForVisit(
    visit: ActiveArchiveSearchVisit,
    entries: List<ArchivedRecordItem>,
    revision: Long,
  ): Boolean {
    if (activeVisit !== visit || !controller.isVisitActive(visit.token) ||
      entries.any { !authorized(it.commodoreId) }) return false
    return controller.restoreBatch(entries, revision)
  }

  /** Explicit restore gated by the live originating [visit]. */
  suspend fun restoreEntryForVisit(
    visit: ActiveArchiveSearchVisit,
    entry: ArchivedRecordItem,
  ): Boolean {
    if (!authorized(entry.commodoreId) || activeVisit !== visit || !controller.isVisitActive(visit.token)) return false
    return controller.restoreEntry(entry)
  }

  /**
   * "Talk to the commodore" from an active objective's details opened by search: leaves the search
   * destination and opens that commodore's conversation through the home's guarded route. Only the
   * started-objective detail it was rendered for may do this; archived details stay read-only.
   */
  fun openCommodoreFromDestination(expectedRouteInstanceId: Long, commodoreId: String): Boolean {
    if (disposed) return false
    val current = activeRoute ?: return false
    val detail = current.route as? ArchiveSearchHostRoute.StartedObjectiveDetail ?: return false
    if (current.instanceId != expectedRouteInstanceId || detail.commodoreId != commodoreId || !authorized(commodoreId)) return false
    clearActiveVisit()
    setRoute(null)
    onOpenCommodoreConversation(commodoreId, null)
    return true
  }

  fun exitDestination(expectedRouteInstanceId: Long): Boolean {
    if (disposed) return false
    val current = activeRoute ?: return false
    if (current.instanceId != expectedRouteInstanceId) return false
    val isDestination = current.route is ArchiveSearchHostRoute.FreshObjectiveDetail ||
      current.route is ArchiveSearchHostRoute.StartedObjectiveDetail ||
      current.route is ArchiveSearchHostRoute.ArchivedFinishedDetail
    if (!isDestination) return false
    clearActiveVisit()
    setRoute(null)
    onExitDestination()
    return true
  }

  fun exitArchivedFinishedDetail(expectedRouteInstanceId: Long): Boolean {
    if (disposed) return false
    val current = activeRoute ?: return false
    if (current.instanceId != expectedRouteInstanceId) return false
    val detail = current.route as? ArchiveSearchHostRoute.ArchivedFinishedDetail ?: return false
    if (detail.returnToFinishedSection) {
      val auth = controller.state.authority
      if (auth != null && auth.canReadSensitiveData && auth.ownsCommodore(detail.commodoreId)) {
        setRoute(
          ArchiveSearchHostRoute.CommodoreArchivedFinished(
            commodoreId = detail.commodoreId,
            returnTarget = detail.sectionReturnTarget,
          ),
        )
        return true
      }
    }
    return exitDestination(expectedRouteInstanceId)
  }

  fun exitArchivedFinishedSection(expectedRouteInstanceId: Long): Boolean {
    if (disposed) return false
    val current = activeRoute ?: return false
    if (current.instanceId != expectedRouteInstanceId) return false
    val section = current.route as? ArchiveSearchHostRoute.CommodoreArchivedFinished ?: return false
    clearActiveVisit()
    setRoute(null)
    onReturnToDeparture(section.returnTarget)
    return true
  }

  fun openArchivedFinishedDetailFromSection(
    expectedRouteInstanceId: Long,
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: Long,
  ): Boolean {
    if (disposed) return false
    val current = activeRoute ?: return false
    if (current.instanceId != expectedRouteInstanceId) return false
    val section = current.route as? ArchiveSearchHostRoute.CommodoreArchivedFinished ?: return false
    if (section.commodoreId != commodoreId || !authorized(commodoreId)) return false
    if (!controller.isGenerationCurrent(expectedGeneration)) return false
    val auth = controller.state.authority ?: return false
    if (!auth.ownsCommodore(commodoreId)) return false
    val ready = controller.state.archivedFinishedByCommodore[commodoreId] as? ArchivedFinishedState.Ready
      ?: return false
    if (ready.items.none { it.commodoreId == commodoreId && it.objectiveId == objectiveId }) return false

    clearActiveVisit()
    setRoute(
      ArchiveSearchHostRoute.ArchivedFinishedDetail(
        commodoreId = commodoreId,
        objectiveId = objectiveId,
        returnToFinishedSection = true,
        sectionReturnTarget = section.returnTarget,
      ),
    )
    return true
  }

  /** Opens verified read-only archived-finished detail directly from an embedded Commodore section. */
  fun openArchivedFinishedDetailDirect(
    commodoreId: String,
    objectiveId: String,
    expectedGeneration: Long,
  ): Boolean {
    if (activeRoute != null || !authorized(commodoreId)) return false
    if (!controller.isGenerationCurrent(expectedGeneration)) return false
    val ready = controller.state.archivedFinishedByCommodore[commodoreId] as? ArchivedFinishedState.Ready
      ?: return false
    if (ready.items.none { it.commodoreId == commodoreId && it.objectiveId == objectiveId }) return false

    clearActiveVisit()
    setRoute(
      ArchiveSearchHostRoute.ArchivedFinishedDetail(
        commodoreId = commodoreId,
        objectiveId = objectiveId,
        returnToFinishedSection = false,
        sectionReturnTarget = SearchReturnTarget.HOME,
      ),
    )
    return true
  }

  private fun clearActiveVisit() {
    activeVisit?.let { controller.cancelVisit(it.token) }
    activeVisit = null
  }

  private fun startVisit(
    surface: ArchiveSearchVisitSurface,
    returnTarget: SearchReturnTarget,
    targetRoute: ArchiveSearchHostRoute,
  ): ActiveArchiveSearchVisit? {
    if (disposed) return null
    if (!authorized()) {
      dismiss()
      return null
    }
    val existing = activeVisit
    if (route == targetRoute && existing != null && controller.isVisitActive(existing.token)) {
      return existing
    }
    val token = controller.beginVisit(surface, returnTarget)
    val rawCallbacks = object : ArchiveSearchNavigationCallbacks {
      override fun onOpenCommodore(commodoreId: String, initialTheaterId: String?) {
        if (activeVisit?.token !== token || !authorized()) return
        clearActiveVisit()
        setRoute(null)
        onOpenCommodoreConversation(commodoreId, initialTheaterId)
      }

      // This callback lacks a rendered directory snapshot. Only selectDestination
      // can authorize a room, so never dispatch an unversioned ID here.
      override fun onOpenTaskForce(taskForceId: String) = Unit

      override fun onOpenObjectiveConversation(commodoreId: String, objectiveId: String) {
        if (activeVisit?.token !== token || !authorized()) return
        clearActiveVisit()
        setRoute(ArchiveSearchHostRoute.StartedObjectiveDetail(commodoreId, objectiveId))
      }

      override fun onOpenFreshObjective(commodoreId: String, objectiveId: String) {
        if (activeVisit?.token !== token || !authorized()) return
        clearActiveVisit()
        setRoute(ArchiveSearchHostRoute.FreshObjectiveDetail(commodoreId, objectiveId))
      }

      override fun onOpenArchivedFinishedReadOnly(commodoreId: String, objectiveId: String) {
        if (activeVisit?.token !== token || !authorized()) return
        clearActiveVisit()
        setRoute(
          ArchiveSearchHostRoute.ArchivedFinishedDetail(
            commodoreId = commodoreId,
            objectiveId = objectiveId,
            returnToFinishedSection = false,
            sectionReturnTarget = SearchReturnTarget.HOME,
          ),
        )
      }

      override fun onOpenArchiveScreen() {
        if (activeVisit?.token !== token || !authorized()) return
        val origin = when (val current = this@ArchiveSearchHomeCoordinator.route) {
          is ArchiveSearchHostRoute.Archive -> current.returnTarget
          is ArchiveSearchHostRoute.ArchiveSearch -> current.archiveReturnTarget
          is ArchiveSearchHostRoute.UnifiedSearch -> current.returnTarget
          else -> SearchReturnTarget.HOME
        }
        openArchive(origin)
      }

      override fun onOpenArchiveSearch() {
        if (activeVisit?.token !== token || !authorized()) return
        val origin = (this@ArchiveSearchHomeCoordinator.route as? ArchiveSearchHostRoute.Archive)?.returnTarget
          ?: SearchReturnTarget.HOME
        openArchiveSearch(origin)
      }

      override fun onClose(returnTarget: SearchReturnTarget) {
        if (activeVisit?.token !== token || !authorized()) return
        val current = this@ArchiveSearchHomeCoordinator.route
        if (current is ArchiveSearchHostRoute.ArchiveSearch && returnTarget == SearchReturnTarget.ARCHIVE) {
          openArchive(current.archiveReturnTarget)
        } else {
          clearActiveVisit()
          setRoute(null)
          onReturnToDeparture(returnTarget)
        }
      }

      override fun onClearReturnTarget() {
        if (activeVisit?.token !== token || !authorized()) return
        this@ArchiveSearchHomeCoordinator.onClearReturnTarget()
      }
    }
    val bound = controller.bindVisitCallbacks(token, rawCallbacks)
    val visit = ActiveArchiveSearchVisit(token = token, boundCallbacks = bound)
    activeVisit = visit
    setRoute(targetRoute)
    return visit
  }

  private fun routeOwnerId(route: ArchiveSearchHostRoute?): String? = when (route) {
    is ArchiveSearchHostRoute.CommodoreArchivedFinished -> route.commodoreId
    is ArchiveSearchHostRoute.FreshObjectiveDetail -> route.commodoreId
    is ArchiveSearchHostRoute.StartedObjectiveDetail -> route.commodoreId
    is ArchiveSearchHostRoute.ArchivedFinishedDetail -> route.commodoreId
    else -> null
  }
}
