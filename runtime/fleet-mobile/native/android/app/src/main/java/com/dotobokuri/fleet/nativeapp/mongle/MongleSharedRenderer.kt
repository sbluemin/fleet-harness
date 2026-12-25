package com.dotobokuri.fleet.nativeapp.mongle

import android.animation.ValueAnimator
import android.content.Context
import android.database.ContentObserver
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES30
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Choreographer
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

// After registration, coverage is read and written only on the GL thread.
internal class MongleRenderGroup(var covered: Boolean)

/**
 * Single shared OpenGL ES 3.0 + EGL context, shader program cache, and render thread
 * for all visible Mongle avatar [android.view.TextureView] rows.
 *
 * - Compiles the `mongle` (`IS_QUAKER=0`) and `quaker` (`IS_QUAKER=1`) programs at most once
 *   per EGL context lifetime (never recompiled during scroll).
 * - Renders only attached/visible surfaces; stops Choreographer completely when off-screen,
 *   backgrounded, or in reduced-motion frozen state.
 * - Converts the shader's straight-RGBA output to premultiplied RGBA in hardware via
 *   `glBlendFuncSeparate(GL_SRC_ALPHA, GL_ZERO, GL_ONE, GL_ZERO)` over a cleared `(0,0,0,0)`
 *   framebuffer so transparent `TextureView` compositing has no halo artifacts.
 */
class MongleSharedRenderer private constructor(
  private val appContext: Context,
  private val assets: MongleAssets,
) {
  val spec: MongleSpec get() = assets.spec

  private val mainHandler = Handler(Looper.getMainLooper())
  private val glThread = HandlerThread("MongleGLRenderer").apply { start() }
  private val glHandler = Handler(glThread.looper)

  private val nextSlotId = AtomicLong(1L)
  private val tickQueued = AtomicBoolean(false)
  private val prewarmAllowed = AtomicBoolean(false)
  private val choreographerScheduled = AtomicBoolean(false)

  @Volatile
  private var foreground: Boolean = true

  @Volatile
  private var reducedMotion: Boolean = readReducedMotion(appContext)

  private var foregroundRefCount = 0
  private var motionObserverRegistered = false
  private val motionObserver = object : ContentObserver(mainHandler) {
    override fun onChange(selfChange: Boolean) {
      refreshReducedMotion()
    }
  }

  // GL-thread-only state
  private var eglDisplay: EGLDisplay = EGL14.EGL_NO_DISPLAY
  private var eglConfig: EGLConfig? = null
  private var eglContext: EGLContext = EGL14.EGL_NO_CONTEXT
  private var pbufferSurface: EGLSurface = EGL14.EGL_NO_SURFACE
  private var vaoId: Int = 0
  private var mongleProgram: ProgramHandle? = null
  private var quakerProgram: ProgramHandle? = null
  private var mongleCompileFailed = false
  private var quakerCompileFailed = false
  private var activeProgramId: Int = 0
  private var eglInitialized = false
  private var eglFailed = false
  private var startTimeMs: Long = 0L

  private val slots = LinkedHashMap<Long, RenderSlot>()
  private val regularSlots = ArrayList<RenderSlot>()
  private val pendingWakeRunnable = Runnable { requestImmediateRender() }

  private val frameCallback = Choreographer.FrameCallback {
    choreographerScheduled.set(false)
    if (!foreground) return@FrameCallback
    prewarmAllowed.set(true)
    queueRenderPass()
  }

  fun acquireForeground() {
    mainHandler.post {
      foregroundRefCount += 1
      if (foregroundRefCount == 1) {
        registerMotionObserver()
        foreground = true
        reducedMotion = readReducedMotion(appContext)
        glHandler.post {
          for (slot in slots.values) {
            slot.needsRedraw = true
          }
          renderFrameOnGlThread()
        }
      }
    }
  }

  fun releaseForeground() {
    mainHandler.post {
      foregroundRefCount = max(0, foregroundRefCount - 1)
      if (foregroundRefCount == 0) {
        foreground = false
        unregisterMotionObserver()
        stopChoreographerOnMain()
        glHandler.removeCallbacks(pendingWakeRunnable)
      }
    }
  }

  fun refreshReducedMotion() {
    val next = readReducedMotion(appContext)
    if (next == reducedMotion) return
    reducedMotion = next
    glHandler.post {
      for (slot in slots.values) {
        slot.needsRedraw = true
      }
      renderFrameOnGlThread()
    }
  }

  internal fun setCovered(group: MongleRenderGroup, covered: Boolean) {
    glHandler.post {
      if (group.covered == covered) return@post
      group.covered = covered
      if (covered || !foreground) return@post

      // Preserve the existing frame and idle phase. If another visible group is
      // animating, its next vsync will service these slots too.
      val nowMs = SystemClock.uptimeMillis()
      var immediate = false
      for (slot in slots.values) {
        if (slot.group !== group || slot.eglSurface == EGL14.EGL_NO_SURFACE) continue
        slot.frames.resume(nowMs)
        if (slot.frames.needsLook(slot.input) || slot.needsRedraw || slot.poseState.isTransitioning() ||
          slot.poseState.currentState != MongleSpec.STATE_IDLE
        ) {
          immediate = true
        }
      }
      if (immediate) queueRenderPass() else if (!reducedMotion) scheduleChoreographerOnMain()
    }
  }

  internal fun registerSlot(input: MongleAvatarInput, group: MongleRenderGroup? = null): Long {
    val slotId = nextSlotId.getAndIncrement()
    glHandler.post {
      val nowMs = SystemClock.uptimeMillis()
      val preset = spec.preset(input.baseId)
      val pose = MonglePoseState(
        spec = spec,
        initialState = input.state,
        initialActivity = input.activity,
        initialTempo = preset.tempo,
        initialIsQuaker = preset.isQuaker,
        nowMs = nowMs,
      )
      slots[slotId] = RenderSlot(
        id = slotId,
        group = group,
        input = input,
        poseState = pose,
      )
    }
    return slotId
  }

  fun updateSlot(slotId: Long, input: MongleAvatarInput) {
    glHandler.post {
      val slot = slots[slotId] ?: return@post
      val nowMs = SystemClock.uptimeMillis()
      val prev = slot.input
      val preset = spec.preset(input.baseId)
      val poseChanged = slot.poseState.updateTarget(
        state = input.state,
        rawActivity = input.activity,
        tempo = preset.tempo,
        isQuaker = preset.isQuaker,
        frozen = reducedMotion,
        nowMs = nowMs,
      )
      if (prev != input || poseChanged) {
        slot.frames.inputChanged(prev, input)
        slot.input = input
        slot.needsRedraw = true
      }
      if (!foreground || !slot.needsRedraw || slot.eglSurface == EGL14.EGL_NO_SURFACE) return@post
      if (slot.group?.covered != true) queueRenderPass()
      else if (slot.frames.canPrewarm(input)) scheduleChoreographerOnMain()
    }
  }

  fun attachSurface(slotId: Long, surfaceTexture: SurfaceTexture, viewWidth: Int, viewHeight: Int) {
    glHandler.post {
      val slot = slots[slotId]
      if (slot == null) {
        surfaceTexture.release()
        return@post
      }
      destroySlotSurfaceOnGlThread(slot, releaseOldTexture = true)
      if (!ensureEglOnGlThread()) {
        surfaceTexture.release()
        return@post
      }
      val res = computeRenderResolution(viewWidth, viewHeight, spec.maxSize, appContext.resources.displayMetrics.density)
      surfaceTexture.setDefaultBufferSize(res, res)
      val eglSurface = EGL14.eglCreateWindowSurface(
        eglDisplay,
        eglConfig,
        surfaceTexture,
        intArrayOf(EGL14.EGL_NONE),
        0,
      )
      if (eglSurface == null || eglSurface == EGL14.EGL_NO_SURFACE) {
        Log.e(TAG, "eglCreateWindowSurface failed: 0x${Integer.toHexString(EGL14.eglGetError())}")
        surfaceTexture.release()
        return@post
      }
      val dims = IntArray(2)
      EGL14.eglQuerySurface(eglDisplay, eglSurface, EGL14.EGL_WIDTH, dims, 0)
      EGL14.eglQuerySurface(eglDisplay, eglSurface, EGL14.EGL_HEIGHT, dims, 1)
      slot.surfaceTexture = surfaceTexture
      slot.eglSurface = eglSurface
      slot.surfaceWidth = if (dims[0] > 0) dims[0] else res
      slot.surfaceHeight = if (dims[1] > 0) dims[1] else res
      slot.frames.resetSurface()
      slot.needsRedraw = true
      if (foreground) {
        if (slot.group?.covered == true) scheduleChoreographerOnMain() else queueRenderPass()
      }
    }
  }

  fun resizeSurface(slotId: Long, viewWidth: Int, viewHeight: Int) {
    glHandler.post {
      val slot = slots[slotId] ?: return@post
      val texture = slot.surfaceTexture ?: return@post
      if (slot.eglSurface == EGL14.EGL_NO_SURFACE) return@post
      val res = computeRenderResolution(viewWidth, viewHeight, spec.maxSize, appContext.resources.displayMetrics.density)
      if (slot.surfaceWidth == res && slot.surfaceHeight == res) return@post
      texture.setDefaultBufferSize(res, res)
      slot.surfaceWidth = res
      slot.surfaceHeight = res
      slot.frames.surfaceResized()
      slot.needsRedraw = true
      if (foreground) {
        if (slot.group?.covered == true) scheduleChoreographerOnMain() else queueRenderPass()
      }
    }
  }

  /**
   * Detaches a [SurfaceTexture] from [slotId] and releases it on the GL thread after
   * `eglDestroySurface`. Callers must return `false` from `onSurfaceTextureDestroyed`.
   */
  fun detachSurface(slotId: Long, surfaceTexture: SurfaceTexture) {
    glHandler.post {
      val slot = slots[slotId]
      if (slot != null && slot.surfaceTexture === surfaceTexture) {
        destroySlotSurfaceOnGlThread(slot, releaseOldTexture = true)
      } else {
        surfaceTexture.release()
      }
      if (!hasAnyAttachedSurface()) {
        stopChoreographerOnMain()
      }
    }
  }

  fun unregisterSlot(slotId: Long) {
    glHandler.post {
      val slot = slots.remove(slotId) ?: return@post
      destroySlotSurfaceOnGlThread(slot, releaseOldTexture = true)
      if (!hasAnyAttachedSurface()) {
        stopChoreographerOnMain()
        glHandler.removeCallbacks(pendingWakeRunnable)
      }
    }
  }

  private fun requestImmediateRender() {
    if (!foreground) return
    queueRenderPass()
  }

  private fun queueRenderPass() {
    if (!tickQueued.compareAndSet(false, true)) return
    glHandler.post {
      tickQueued.set(false)
      renderFrameOnGlThread()
    }
  }

  private fun renderFrameOnGlThread() {
    if (!foreground || !hasAnyAttachedSurface()) {
      stopChoreographerOnMain()
      return
    }
    if (!ensureEglOnGlThread()) return

    val nowMs = SystemClock.uptimeMillis()
    if (startTimeMs == 0L) startTimeMs = nowMs
    val elapsedSec = (nowMs - startTimeMs) * 0.001f
    val frozen = reducedMotion

    var needsNextFrame = false
    var earliestPendingSwitchMs = Long.MAX_VALUE

    // Up to one offscreen correction per vsync, after current visible rows. No
    // captured slot IDs: detached or replaced sessions disappear from this pass.
    val morePrewarm = drawMongleFrames(
      slots = slots.values,
      regular = regularSlots,
      allowPrewarm = prewarmAllowed.getAndSet(false),
      attached = { it.eglSurface != EGL14.EGL_NO_SURFACE },
      hidden = { it.group?.covered == true },
      first = { it.frames.needsLook(it.input) },
      canPrewarm = { it.frames.canPrewarm(it.input) },
    ) { slot ->
      val covered = slot.group?.covered == true
      val pose = slot.poseState
      if (!covered) {
        if (pose.advance(frozen, nowMs)) slot.needsRedraw = true
        pose.nextPendingSwitchAtMs()?.let { earliestPendingSwitchMs = minOf(earliestPendingSwitchMs, it) }
      }
      val due = slot.frames.needsLook(slot.input) || slot.needsRedraw ||
        (!frozen && isAnimationDue(slot, nowMs))
      if (due) {
        val preset = spec.preset(slot.input.baseId)
        val program = ensureProgramOnGlThread(preset.isQuaker)
        val success = program != null && drawSlotOnGlThread(slot, preset, program, elapsedSec, frozen)
        slot.frames.record(slot.input, nowMs, success)
        slot.needsRedraw = !success
        if (!success) {
          // Only compilation failures are permanent. A transient EGL failure still needs a retry.
          val compileFailed = if (preset.isQuaker) quakerCompileFailed else mongleCompileFailed
          if (compileFailed) return@drawMongleFrames
          if (!covered && slot.frames.canPrewarm(slot.input)) needsNextFrame = true
        } else if (!covered && slot.frames.needsLook(slot.input)) {
          needsNextFrame = true
        }
      }
      if (!covered && !frozen) needsNextFrame = true
    }

    glHandler.removeCallbacks(pendingWakeRunnable)
    if (needsNextFrame || morePrewarm) {
      scheduleChoreographerOnMain()
    } else if (earliestPendingSwitchMs != Long.MAX_VALUE) {
      val delay = max(1L, earliestPendingSwitchMs - nowMs)
      glHandler.postDelayed(pendingWakeRunnable, delay)
    }
  }

  private fun isAnimationDue(slot: RenderSlot, nowMs: Long): Boolean {
    val pose = slot.poseState
    if (pose.isTransitioning()) return nowMs - slot.frames.lastSwapMs >= TRANSITION_INTERVAL_MS
    if (pose.currentState == MongleSpec.STATE_RUNNING || pose.currentState == MongleSpec.STATE_ERROR) {
      return nowMs - slot.frames.lastSwapMs >= ACTIVE_INTERVAL_MS
    }
    // Keep unchanged idle submissions spread over the same 50ms period after a reveal.
    val phase = (slot.id * 19L) % IDLE_INTERVAL_MS
    return (nowMs + phase) / IDLE_INTERVAL_MS != (slot.frames.idleSinceMs + phase) / IDLE_INTERVAL_MS
  }

  private fun drawSlotOnGlThread(
    slot: RenderSlot,
    preset: MonglePreset,
    program: ProgramHandle,
    timeSec: Float,
    frozen: Boolean,
  ): Boolean {
    val width = slot.surfaceWidth.coerceAtLeast(1)
    val height = slot.surfaceHeight.coerceAtLeast(1)
    // TextureView puts its own view size back when the app returns, without telling its listener.
    slot.surfaceTexture?.setDefaultBufferSize(width, height)
    if (!EGL14.eglMakeCurrent(eglDisplay, slot.eglSurface, slot.eglSurface, eglContext)) {
      Log.e(TAG, "eglMakeCurrent(window) failed: 0x${Integer.toHexString(EGL14.eglGetError())}")
      return false
    }

    GLES30.glViewport(0, 0, width, height)
    GLES30.glDisable(GLES30.GL_DEPTH_TEST)
    GLES30.glDisable(GLES30.GL_CULL_FACE)
    GLES30.glClearColor(0f, 0f, 0f, 0f)
    GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)

    // Shader outputs straight RGBA; premultiply in hardware for Android TextureView compositing.
    GLES30.glEnable(GLES30.GL_BLEND)
    GLES30.glBlendFuncSeparate(
      GLES30.GL_SRC_ALPHA,
      GLES30.GL_ZERO,
      GLES30.GL_ONE,
      GLES30.GL_ZERO,
    )

    if (activeProgramId != program.programId) {
      GLES30.glUseProgram(program.programId)
      activeProgramId = program.programId
    }
    GLES30.glBindVertexArray(vaoId)

    val stateCode = spec.stateCode(slot.poseState.currentState)
    val activityCode = spec.activityCode(slot.poseState.settledActivity)
    val transBlend = if (frozen) 1f else slot.poseState.transProgress
    val prevStateCode = if (transBlend >= 1f) stateCode else spec.stateCode(slot.poseState.prevState)
    val prevActivityCode = if (transBlend >= 1f) {
      activityCode
    } else {
      spec.activityCode(slot.poseState.prevActivity)
    }
    val roleCode = spec.roleCode(slot.input.role)
    val color = spec.resolveColor(preset, slot.input.tone, slot.input.role)

    GLES30.glUniform1f(program.uTime, if (frozen) 0f else timeSec)
    GLES30.glUniform1f(program.uTempo, preset.tempo)
    GLES30.glUniform1f(program.uPhase, preset.phase)
    GLES30.glUniform1f(program.uFuzz, spec.fuzz)
    GLES30.glUniform1f(program.uYaw, spec.yaw)
    GLES30.glUniform1f(program.uPitch, spec.pitch)
    GLES30.glUniform1i(program.uShape, preset.shape)
    GLES30.glUniform1i(program.uQuaker, preset.morph)
    GLES30.glUniform1i(program.uState, stateCode)
    GLES30.glUniform1i(program.uActivity, activityCode)
    GLES30.glUniform1i(program.uPrevState, prevStateCode)
    GLES30.glUniform1i(program.uPrevActivity, prevActivityCode)
    GLES30.glUniform1f(program.uTransBlend, transBlend)
    GLES30.glUniform1i(program.uRole, roleCode)
    GLES30.glUniform1i(program.uMini, 0)
    GLES30.glUniform1i(program.uStatic, if (frozen) 1 else 0)
    GLES30.glUniform1i(program.uLightBg, if (slot.input.lightBg) 1 else 0)
    GLES30.glUniform3f(program.uBaseCol, color[0], color[1], color[2])
    GLES30.glUniform2f(program.uFragOffset, 0f, (spec.maxSize - height).toFloat())
    GLES30.glUniform1i(program.uLoopZero, 0)

    GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)

    if (!EGL14.eglSwapBuffers(eglDisplay, slot.eglSurface)) {
      Log.w(TAG, "eglSwapBuffers failed: 0x${Integer.toHexString(EGL14.eglGetError())}")
      return false
    }
    return true
  }

  private fun ensureEglOnGlThread(): Boolean {
    if (eglInitialized) return true
    if (eglFailed) return false

    val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    if (display == EGL14.EGL_NO_DISPLAY) {
      markEglFailed("eglGetDisplay returned EGL_NO_DISPLAY")
      return false
    }
    val version = IntArray(2)
    if (!EGL14.eglInitialize(display, version, 0, version, 1)) {
      markEglFailed("eglInitialize failed")
      return false
    }

    val config = chooseEglConfig(display, EGLExt.EGL_OPENGL_ES3_BIT_KHR)
      ?: chooseEglConfig(display, EGL14.EGL_OPENGL_ES2_BIT)
    if (config == null) {
      EGL14.eglTerminate(display)
      markEglFailed("No matching RGBA8 EGLConfig")
      return false
    }

    val contextAttribs = intArrayOf(
      EGL14.EGL_CONTEXT_CLIENT_VERSION, 3,
      EGL14.EGL_NONE,
    )
    val context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, contextAttribs, 0)
    if (context == null || context == EGL14.EGL_NO_CONTEXT) {
      EGL14.eglTerminate(display)
      markEglFailed("eglCreateContext(ES3) failed")
      return false
    }

    val pbufferAttribs = intArrayOf(
      EGL14.EGL_WIDTH, 1,
      EGL14.EGL_HEIGHT, 1,
      EGL14.EGL_NONE,
    )
    val pbuffer = EGL14.eglCreatePbufferSurface(display, config, pbufferAttribs, 0)
    if (pbuffer == null || pbuffer == EGL14.EGL_NO_SURFACE) {
      EGL14.eglDestroyContext(display, context)
      EGL14.eglTerminate(display)
      markEglFailed("eglCreatePbufferSurface failed")
      return false
    }

    if (!EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)) {
      EGL14.eglDestroySurface(display, pbuffer)
      EGL14.eglDestroyContext(display, context)
      EGL14.eglTerminate(display)
      markEglFailed("eglMakeCurrent(pbuffer) failed")
      return false
    }

    val vaos = IntArray(1)
    GLES30.glGenVertexArrays(1, vaos, 0)
    vaoId = vaos[0]
    GLES30.glBindVertexArray(vaoId)

    eglDisplay = display
    eglConfig = config
    eglContext = context
    pbufferSurface = pbuffer
    eglInitialized = true
    return true
  }

  private fun chooseEglConfig(display: EGLDisplay, renderableType: Int): EGLConfig? {
    val attribs = intArrayOf(
      EGL14.EGL_RENDERABLE_TYPE, renderableType,
      EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT,
      EGL14.EGL_RED_SIZE, 8,
      EGL14.EGL_GREEN_SIZE, 8,
      EGL14.EGL_BLUE_SIZE, 8,
      EGL14.EGL_ALPHA_SIZE, 8,
      EGL14.EGL_DEPTH_SIZE, 0,
      EGL14.EGL_STENCIL_SIZE, 0,
      EGL14.EGL_NONE,
    )
    val configs = arrayOfNulls<EGLConfig>(1)
    val numConfigs = IntArray(1)
    if (!EGL14.eglChooseConfig(display, attribs, 0, configs, 0, 1, numConfigs, 0)) {
      return null
    }
    return if (numConfigs[0] > 0) configs[0] else null
  }

  private fun ensureProgramOnGlThread(isQuaker: Boolean): ProgramHandle? {
    if (isQuaker) {
      quakerProgram?.let { return it }
      if (quakerCompileFailed) return null
    } else {
      mongleProgram?.let { return it }
      if (mongleCompileFailed) return null
    }

    if (!EGL14.eglMakeCurrent(eglDisplay, pbufferSurface, pbufferSurface, eglContext)) {
      return null
    }

    val compiled = compileProgramOnGlThread(
      vertexSource = assets.vertexSource,
      fragmentSource = assets.buildFragmentSource(isQuaker),
      label = if (isQuaker) "quaker" else "mongle",
    )
    if (compiled == null) {
      if (isQuaker) quakerCompileFailed = true else mongleCompileFailed = true
      return null
    }
    if (isQuaker) {
      quakerProgram = compiled
    } else {
      mongleProgram = compiled
    }
    return compiled
  }

  private fun compileProgramOnGlThread(
    vertexSource: String,
    fragmentSource: String,
    label: String,
  ): ProgramHandle? {
    val vs = compileShader(GLES30.GL_VERTEX_SHADER, vertexSource, "$label-vs") ?: return null
    val fs = compileShader(GLES30.GL_FRAGMENT_SHADER, fragmentSource, "$label-fs")
    if (fs == null) {
      GLES30.glDeleteShader(vs)
      return null
    }
    val program = GLES30.glCreateProgram()
    if (program == 0) {
      GLES30.glDeleteShader(vs)
      GLES30.glDeleteShader(fs)
      return null
    }
    GLES30.glAttachShader(program, vs)
    GLES30.glAttachShader(program, fs)
    GLES30.glLinkProgram(program)
    GLES30.glDeleteShader(vs)
    GLES30.glDeleteShader(fs)

    val status = IntArray(1)
    GLES30.glGetProgramiv(program, GLES30.GL_LINK_STATUS, status, 0)
    if (status[0] == 0) {
      Log.e(TAG, "Program link failed ($label): ${GLES30.glGetProgramInfoLog(program)}")
      GLES30.glDeleteProgram(program)
      return null
    }
    return ProgramHandle(program)
  }

  private fun compileShader(type: Int, source: String, label: String): Int? {
    val shader = GLES30.glCreateShader(type)
    if (shader == 0) return null
    GLES30.glShaderSource(shader, source)
    GLES30.glCompileShader(shader)
    val status = IntArray(1)
    GLES30.glGetShaderiv(shader, GLES30.GL_COMPILE_STATUS, status, 0)
    if (status[0] == 0) {
      Log.e(TAG, "Shader compile failed ($label): ${GLES30.glGetShaderInfoLog(shader)}")
      GLES30.glDeleteShader(shader)
      return null
    }
    return shader
  }

  private fun destroySlotSurfaceOnGlThread(slot: RenderSlot, releaseOldTexture: Boolean) {
    if (slot.eglSurface != EGL14.EGL_NO_SURFACE && eglInitialized) {
      if (EGL14.eglGetCurrentSurface(EGL14.EGL_DRAW) == slot.eglSurface) {
        EGL14.eglMakeCurrent(eglDisplay, pbufferSurface, pbufferSurface, eglContext)
      }
      EGL14.eglDestroySurface(eglDisplay, slot.eglSurface)
      slot.eglSurface = EGL14.EGL_NO_SURFACE
    }
    if (releaseOldTexture) {
      slot.surfaceTexture?.release()
      slot.surfaceTexture = null
    }
  }

  private fun hasAnyAttachedSurface(): Boolean {
    for (slot in slots.values) {
      if (slot.eglSurface != EGL14.EGL_NO_SURFACE) return true
    }
    return false
  }

  private fun scheduleChoreographerOnMain() {
    if (!foreground) return
    if (!choreographerScheduled.compareAndSet(false, true)) return
    mainHandler.post {
      if (!foreground) {
        choreographerScheduled.set(false)
        return@post
      }
      Choreographer.getInstance().postFrameCallback(frameCallback)
    }
  }

  private fun stopChoreographerOnMain() {
    choreographerScheduled.set(false)
    mainHandler.post {
      Choreographer.getInstance().removeFrameCallback(frameCallback)
    }
  }

  private fun registerMotionObserver() {
    if (motionObserverRegistered) return
    try {
      val uri = Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE)
      appContext.contentResolver.registerContentObserver(uri, false, motionObserver)
      motionObserverRegistered = true
    } catch (_: Exception) {
      motionObserverRegistered = false
    }
  }

  private fun unregisterMotionObserver() {
    if (!motionObserverRegistered) return
    try {
      appContext.contentResolver.unregisterContentObserver(motionObserver)
    } catch (_: Exception) {
      // Ignore unregister errors on shutdown.
    }
    motionObserverRegistered = false
  }

  private fun markEglFailed(reason: String) {
    Log.e(TAG, reason)
    eglFailed = true
  }

  private class RenderSlot(
    val id: Long,
    var input: MongleAvatarInput,
    val poseState: MonglePoseState,
    var surfaceTexture: SurfaceTexture? = null,
    var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE,
    var surfaceWidth: Int = 0,
    var surfaceHeight: Int = 0,
    val group: MongleRenderGroup?,
    var needsRedraw: Boolean = true,
    val frames: MongleFrameState = MongleFrameState(),
  )

  private class ProgramHandle(val programId: Int) {
    val uTime = GLES30.glGetUniformLocation(programId, "uTime")
    val uTempo = GLES30.glGetUniformLocation(programId, "uTempo")
    val uPhase = GLES30.glGetUniformLocation(programId, "uPhase")
    val uFuzz = GLES30.glGetUniformLocation(programId, "uFuzz")
    val uYaw = GLES30.glGetUniformLocation(programId, "uYaw")
    val uPitch = GLES30.glGetUniformLocation(programId, "uPitch")
    val uShape = GLES30.glGetUniformLocation(programId, "uShape")
    val uQuaker = GLES30.glGetUniformLocation(programId, "uQuaker")
    val uState = GLES30.glGetUniformLocation(programId, "uState")
    val uActivity = GLES30.glGetUniformLocation(programId, "uActivity")
    val uPrevState = GLES30.glGetUniformLocation(programId, "uPrevState")
    val uPrevActivity = GLES30.glGetUniformLocation(programId, "uPrevActivity")
    val uTransBlend = GLES30.glGetUniformLocation(programId, "uTransBlend")
    val uRole = GLES30.glGetUniformLocation(programId, "uRole")
    val uMini = GLES30.glGetUniformLocation(programId, "uMini")
    val uStatic = GLES30.glGetUniformLocation(programId, "uStatic")
    val uLightBg = GLES30.glGetUniformLocation(programId, "uLightBg")
    val uBaseCol = GLES30.glGetUniformLocation(programId, "uBaseCol")
    val uFragOffset = GLES30.glGetUniformLocation(programId, "uFragOffset")
    val uLoopZero = GLES30.glGetUniformLocation(programId, "uLoopZero")
  }

  companion object {
    private const val TAG = "MongleSharedRenderer"
    private const val TRANSITION_INTERVAL_MS = 16L
    private const val ACTIVE_INTERVAL_MS = 33L
    private const val IDLE_INTERVAL_MS = 50L

    @Volatile
    private var instance: MongleSharedRenderer? = null

    fun getInstance(context: Context): MongleSharedRenderer {
      instance?.let { return it }
      synchronized(this) {
        instance?.let { return it }
        val appCtx = context.applicationContext
        val created = MongleSharedRenderer(appCtx, MongleAssets.load(appCtx))
        instance = created
        return created
      }
    }

    internal fun computeRenderResolution(viewWidth: Int, viewHeight: Int, maxSize: Int, density: Float): Int {
      val pixels = max(viewWidth, viewHeight)
      if (pixels <= 0) return min(96, maxSize)
      // Size against the measured TextureView (a drawer row can constrain the 44dp
      // avatar to 32dp). Cap the ray-marched texture at two samples per dp, not layout.
      val samples = kotlin.math.ceil(pixels * 2f / density.coerceAtLeast(1f)).toInt()
      return minOf(pixels, samples.coerceIn(56, 128), maxSize)
    }

    private fun readReducedMotion(context: Context): Boolean {
      if (!ValueAnimator.areAnimatorsEnabled()) return true
      return try {
        Settings.Global.getFloat(
          context.contentResolver,
          Settings.Global.ANIMATOR_DURATION_SCALE,
          1f,
        ) == 0f
      } catch (_: Exception) {
        false
      }
    }
  }
}
