package com.dotobokuri.fleet.mobile

import android.app.Activity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch

/**
 * Observes WindowLayoutInfo changes (e.g. fold/unfold transitions) so the host
 * immediately recomputes the current window's pre-keyboard safe viewport bounds.
 */
internal fun observeWindowLayoutChanges(activity: Activity, changed: () -> Unit): Job? {
  val owner = activity as? LifecycleOwner ?: return null
  return owner.lifecycleScope.launch {
    owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
      WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity)
        .catch { /* Ignore unavailable window extension errors; layout/inset callbacks still update bounds. */ }
        .collect { changed() }
    }
  }
}
