package com.dotobokuri.fleet.nativeapp.ui.home

import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import kotlin.math.min
import kotlin.math.roundToInt

@Immutable
data class HomeScopeKey(
  val activeConsoleId: String,
  val accountKey: String,
)

enum class HomeConnectionStatus(val labelKo: String, val labelEn: String) {
  LIVE("연결됨", "Connected"),
  CONNECTING("연결 중", "Connecting"),
  RECONNECTING("재연결 중", "Reconnecting"),
  OFFLINE("오프라인", "Offline"),
  FAILED("연결 오류", "Connection error"),
  ;

  fun label(isKorean: Boolean): String = if (isKorean) labelKo else labelEn
}

enum class HomeTab(val labelKo: String, val labelEn: String) {
  HOME("홈", "Home"),
  CONVERSATION("대화", "Chat"),
  MORE("더보기", "More"),
  ;

  fun label(isKorean: Boolean): String = if (isKorean) labelKo else labelEn
}

@Immutable
data class HomeUiModel(
  val activeConsoleId: String,
  val accountKey: String,
  val consoleLabel: String,
  val connectionStatus: HomeConnectionStatus,
  val commodores: List<CommodoreItem>,
  val isLoading: Boolean = false,
  val isRefreshing: Boolean = false,
  val errorMessage: String? = null,
  val sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
) {
  val scopeKey: HomeScopeKey
    get() = HomeScopeKey(activeConsoleId = activeConsoleId, accountKey = accountKey)
}

@Stable
class HomeScopeState(
  val scopeKey: HomeScopeKey,
  initialTab: HomeTab = HomeTab.HOME,
  initialSelectedCommodoreId: String? = null,
  initialHomeListIndex: Int = 0,
  initialHomeListOffset: Int = 0,
  initialSplitOverviewIndex: Int = 0,
  initialSplitOverviewOffset: Int = 0,
) {
  var activeTab: HomeTab by mutableStateOf(initialTab)
    private set

  var selectedCommodoreId: String? by mutableStateOf(initialSelectedCommodoreId)
    private set

  var admiralSelected by mutableStateOf(false)
    private set
  internal var returnToAdmiral by mutableStateOf(false)
    private set

  fun openAdmiral() {
    selectedCommodoreId = null
    admiralSelected = true
    returnToAdmiral = false
    closeSearch()
    activeTab = HomeTab.CONVERSATION
  }

  fun rememberAdmiralOrigin() {
    returnToAdmiral = true
  }

  fun leaveConversation() {
    if (returnToAdmiral) openAdmiral() else returnToHome()
  }

  fun disableAdmiral() {
    if (admiralSelected && activeTab == HomeTab.CONVERSATION) returnToHome()
    admiralSelected = false
    returnToAdmiral = false
  }

  var isSearchOpen: Boolean by mutableStateOf(false)
    private set

  var searchQuery: String by mutableStateOf("")
    private set

  val homeListState: LazyListState = LazyListState(
    firstVisibleItemIndex = initialHomeListIndex,
    firstVisibleItemScrollOffset = initialHomeListOffset,
  )
  val drawerListState: LazyListState = LazyListState()
  val splitOverviewListState: LazyListState = LazyListState(
    firstVisibleItemIndex = initialSplitOverviewIndex,
    firstVisibleItemScrollOffset = initialSplitOverviewOffset,
  )

  fun selectTab(tab: HomeTab) {
    if (tab != HomeTab.CONVERSATION) returnToAdmiral = false
    activeTab = tab
  }

  fun openCommodoreConversation(commodoreId: String) {
    admiralSelected = false
    returnToAdmiral = false
    selectedCommodoreId = commodoreId
    isSearchOpen = false
    searchQuery = ""
    activeTab = HomeTab.CONVERSATION
  }

  fun returnToHome() {
    activeTab = HomeTab.HOME
  }

  fun openSearch() {
    isSearchOpen = true
  }

  fun closeSearch() {
    isSearchOpen = false
    searchQuery = ""
  }

  fun updateSearchQuery(query: String) {
    searchQuery = query
  }

  fun reconcileCommodores(
    commodores: List<CommodoreItem>,
    isLoading: Boolean,
    errorMessage: String?,
  ) {
    if (isLoading || errorMessage != null) return
    val currentId = selectedCommodoreId ?: return
    if (commodores.none { it.id == currentId }) {
      selectedCommodoreId = null
      if (activeTab == HomeTab.CONVERSATION) {
        activeTab = HomeTab.HOME
      }
    }
  }
}

@Stable
class HomeNavigationStore {
  private val scopes = LinkedHashMap<HomeScopeKey, HomeScopeState>()

  fun scopeFor(key: HomeScopeKey): HomeScopeState =
    scopes.getOrPut(key) { HomeScopeState(key) }

  internal fun snapshotEntries(): List<ArrayList<String>> =
    scopes.values.toList().takeLast(MAX_SAVED_SCOPES).map { state ->
      arrayListOf(
        state.scopeKey.activeConsoleId,
        state.scopeKey.accountKey,
        state.activeTab.name,
        state.selectedCommodoreId.orEmpty(),
        state.homeListState.firstVisibleItemIndex.toString(),
        state.homeListState.firstVisibleItemScrollOffset.toString(),
        state.splitOverviewListState.firstVisibleItemIndex.toString(),
        state.splitOverviewListState.firstVisibleItemScrollOffset.toString(),
        state.admiralSelected.toString(),
        state.returnToAdmiral.toString(),
      )
    }

  internal fun restoreEntries(entries: List<ArrayList<String>>) {
    for (row in entries) {
      if (row.size < 8) continue
      val key = HomeScopeKey(activeConsoleId = row[0], accountKey = row[1])
      val tab = runCatching { HomeTab.valueOf(row[2]) }.getOrDefault(HomeTab.HOME)
      val selectedId = row[3].ifEmpty { null }
      val restored = HomeScopeState(
        scopeKey = key,
        initialTab = tab,
        initialSelectedCommodoreId = selectedId,
        initialHomeListIndex = row[4].toIntOrNull()?.coerceAtLeast(0) ?: 0,
        initialHomeListOffset = row[5].toIntOrNull()?.coerceAtLeast(0) ?: 0,
        initialSplitOverviewIndex = row[6].toIntOrNull()?.coerceAtLeast(0) ?: 0,
        initialSplitOverviewOffset = row[7].toIntOrNull()?.coerceAtLeast(0) ?: 0,
      )
      if (row.getOrNull(8) == "true") {
        restored.openAdmiral()
        restored.selectTab(tab)
      }
      if (row.getOrNull(9) == "true") restored.rememberAdmiralOrigin()
      scopes[key] = restored
    }
  }

  companion object {
    private const val MAX_SAVED_SCOPES = 16

    // Saves only non-sensitive per-(consoleId, accountKey) navigation & scroll indices.
    val Saver: Saver<HomeNavigationStore, ArrayList<ArrayList<String>>> = Saver(
      save = { store -> ArrayList(store.snapshotEntries()) },
      restore = { saved ->
        HomeNavigationStore().apply { restoreEntries(saved) }
      },
    )
  }
}

@Composable
fun rememberHomeNavigationStore(): HomeNavigationStore =
  rememberSaveable(saver = HomeNavigationStore.Saver) { HomeNavigationStore() }

fun resolveHomeSplitListWidthDp(
  safeWidthDp: Float,
  safeHeightDp: Float,
): Dp? {
  if (!safeWidthDp.isFinite() || !safeHeightDp.isFinite()) return null
  // Unfolded foldables in portrait (e.g., Galaxy Z Fold 2 1768x2208 ≈ 589dp wide) enter 2-pane split,
  // while folded cover screens (~320-360dp), Flip 5 (~360-411dp), and phone landscape (<480dp tall) stay single-pane.
  if (safeWidthDp < 560f || safeHeightDp < 480f) return null
  val minListWidth = if (safeWidthDp >= 640f) 240f else 220f
  val minContentWidth = if (safeWidthDp >= 640f) 360f else 340f
  val maxByContent = safeWidthDp - minContentWidth
  if (maxByContent < minListWidth) return null
  val preferredRatio = if (safeWidthDp >= 640f) 0.32f else 0.40f
  val preferred = (safeWidthDp * preferredRatio).roundToInt().toFloat()
  return min(380f, min(maxByContent, preferred.coerceAtLeast(minListWidth))).dp
}

fun resolveHomeDrawerWidthDp(windowWidthDp: Dp): Dp {
  val candidate = (windowWidthDp - 28.dp).coerceAtLeast(240.dp)
  return if (candidate < 388.dp) candidate else 388.dp
}

@Composable
internal fun rememberReducedMotionEnabled(): Boolean {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val readSetting = remember(context) {
    {
      runCatching {
        Settings.Global.getFloat(
          context.contentResolver,
          Settings.Global.ANIMATOR_DURATION_SCALE,
          1f,
        ) <= 0f
      }.getOrDefault(false)
    }
  }
  var reducedMotion by remember(context) { mutableStateOf(readSetting()) }

  DisposableEffect(context, lifecycleOwner) {
    val resolver = context.contentResolver
    val uri = Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE)
    val contentObserver = object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) {
        reducedMotion = readSetting()
      }
    }
    if (uri != null) {
      runCatching { resolver.registerContentObserver(uri, false, contentObserver) }
    }
    val lifecycleObserver = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        reducedMotion = readSetting()
      }
    }
    lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
    reducedMotion = readSetting()

    onDispose {
      runCatching { resolver.unregisterContentObserver(contentObserver) }
      lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
    }
  }

  return reducedMotion
}
