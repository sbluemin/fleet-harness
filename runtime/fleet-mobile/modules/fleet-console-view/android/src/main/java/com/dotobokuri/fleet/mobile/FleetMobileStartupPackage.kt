package com.dotobokuri.fleet.mobile

import android.app.Activity
import android.content.Context
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class FleetMobileStartupPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(
      object : ReactActivityLifecycleListener {
        override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
          if (activity != null) {
            FleetMobileWarmup.onMainActivityCreate(activity)
          }
        }

        override fun onDestroy(activity: Activity?) {
          if (activity != null) {
            FleetMobileWarmup.onMainActivityDestroy(activity)
          }
        }
      },
    )
}
