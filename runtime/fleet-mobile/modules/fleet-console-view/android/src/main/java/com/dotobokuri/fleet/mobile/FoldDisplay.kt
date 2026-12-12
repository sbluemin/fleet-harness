package com.dotobokuri.fleet.mobile

import android.app.Activity
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch

/** Some window extensions omit the fold when its bounds do not intersect the app window.
 * In that case require a live, fully open hinge reading, never a cached posture or screen size. */
internal fun observeUnfoldedDisplay(activity: Activity, changed: (Boolean) -> Unit): Job? {
  val owner = activity as? LifecycleOwner ?: return null
  val posture = WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity)
    .map { it.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull()?.state }
    .catch { emit(null) }
    .onStart { emit(null) }
  return owner.lifecycleScope.launch {
    owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
      try {
        combine(posture, flatHinge(activity)) { state, flat ->
          if (state == null) flat else state == FoldingFeature.State.FLAT
        }.distinctUntilChanged().collect { changed(it) }
      } finally {
        changed(false)
      }
    }
  }
}

private fun flatHinge(activity: Activity): Flow<Boolean> = callbackFlow {
  trySend(false)
  val manager = activity.getSystemService(SensorManager::class.java)
  val hinge = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) manager?.getDefaultSensor(Sensor.TYPE_HINGE_ANGLE) else null
  if (manager == null || hinge == null) {
    close()
    return@callbackFlow
  }
  val listener = object : SensorEventListener {
    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    override fun onSensorChanged(event: SensorEvent) {
      trySend(event.values[0] in 170f..180f)
    }
  }
  manager.registerListener(listener, hinge, SensorManager.SENSOR_DELAY_NORMAL)
  awaitClose { manager.unregisterListener(listener) }
}
