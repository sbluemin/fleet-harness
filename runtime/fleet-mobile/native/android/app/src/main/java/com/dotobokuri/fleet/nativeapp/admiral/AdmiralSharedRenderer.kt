package com.dotobokuri.fleet.nativeapp.admiral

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
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

internal class AdmiralRenderGroup(var covered: Boolean)

internal data class AdmiralAvatarInput(
  val style: AdmiralStyle = AdmiralStyle.DEFAULT,
  val state: String = "idle",
  val activity: String? = null,
  val attentionTone: String = "warn",
  val mini: Boolean = false,
  val lightBg: Boolean = false,
  val reducedMotion: Boolean = false,
)

/**
 * Single shared OpenGL ES 3.0 + EGL context, shader program cache, and render thread
 * for all visible 3D Admiral Starlight Fairy [android.view.TextureView] surfaces.
 */
internal class AdmiralSharedRenderer private constructor(
  private val appContext: Context,
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val glThread = HandlerThread("AdmiralGLRenderer").apply { start() }
  private val glHandler = Handler(glThread.looper)

  private val nextSlotId = AtomicLong(1L)
  private val tickQueued = AtomicBoolean(false)
  private val choreographerScheduled = AtomicBoolean(false)

  @Volatile
  private var foreground: Boolean = true

  @Volatile
  private var osReducedMotion: Boolean = readReducedMotion(appContext)

  @Volatile
  var glUnavailable: Boolean = false
    private set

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
  private var program: ProgramHandle? = null
  private var compileFailed = false
  private var eglInitialized = false
  private var eglFailed = false
  private var startTimeMs: Long = 0L

  private val rigScratchOut = AdmiralAnimRig()
  private val rigScratchCurr = AdmiralAnimRig()
  private val rigScratchPrev = AdmiralAnimRig()

  private val slots = LinkedHashMap<Long, RenderSlot>()

  private val frameCallback = Choreographer.FrameCallback {
    choreographerScheduled.set(false)
    if (!foreground) return@FrameCallback
    queueRenderPass()
  }

  fun acquireForeground() {
    mainHandler.post {
      foregroundRefCount += 1
      if (foregroundRefCount == 1) {
        registerMotionObserver()
        foreground = true
        osReducedMotion = readReducedMotion(appContext)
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
      }
    }
  }

  fun refreshReducedMotion() {
    val next = readReducedMotion(appContext)
    if (next == osReducedMotion) return
    osReducedMotion = next
    glHandler.post {
      for (slot in slots.values) {
        slot.needsRedraw = true
      }
      renderFrameOnGlThread()
    }
  }

  fun setCovered(group: AdmiralRenderGroup, covered: Boolean) {
    glHandler.post {
      if (group.covered == covered) return@post
      group.covered = covered
      if (covered) {
        for (slot in slots.values) {
          if (slot.group === group) slot.rig.resetTrick()
        }
        return@post
      }
      if (!foreground) return@post
      var hasVisible = false
      for (slot in slots.values) {
        if (slot.group !== group || slot.eglSurface == EGL14.EGL_NO_SURFACE) continue
        slot.needsRedraw = true
        hasVisible = true
      }
      if (hasVisible) queueRenderPass()
    }
  }

  fun registerSlot(
    input: AdmiralAvatarInput,
    group: AdmiralRenderGroup?,
    onUnavailable: () -> Unit,
  ): Long {
    val slotId = nextSlotId.getAndIncrement()
    glHandler.post {
      if (glUnavailable) {
        mainHandler.post(onUnavailable)
        return@post
      }
      slots[slotId] = RenderSlot(
        id = slotId,
        group = group,
        input = input,
        rig = AdmiralRigController(initialState = input.state),
        onUnavailable = onUnavailable,
      )
    }
    return slotId
  }

  fun updateSlot(slotId: Long, input: AdmiralAvatarInput) {
    glHandler.post {
      val slot = slots[slotId] ?: return@post
      val prev = slot.input
      if (prev == input) return@post
      val nowMs = SystemClock.uptimeMillis()
      val frozen = osReducedMotion || input.reducedMotion
      slot.rig.updateState(input.state, frozen, nowMs)
      slot.input = input
      slot.needsRedraw = true
      if (foreground && slot.eglSurface != EGL14.EGL_NO_SURFACE && slot.group?.covered != true) {
        queueRenderPass()
      }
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
        notifyUnavailableOnGlThread()
        return@post
      }
      val res = computeRenderResolution(viewWidth, viewHeight, appContext.resources.displayMetrics.density)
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
      slot.lastSwapMs = 0L
      slot.needsRedraw = true
      if (foreground && slot.group?.covered != true) {
        queueRenderPass()
      }
    }
  }

  fun resizeSurface(slotId: Long, viewWidth: Int, viewHeight: Int) {
    glHandler.post {
      val slot = slots[slotId] ?: return@post
      val texture = slot.surfaceTexture ?: return@post
      if (slot.eglSurface == EGL14.EGL_NO_SURFACE) return@post
      val res = computeRenderResolution(viewWidth, viewHeight, appContext.resources.displayMetrics.density)
      if (slot.surfaceWidth == res && slot.surfaceHeight == res) return@post
      texture.setDefaultBufferSize(res, res)
      slot.surfaceWidth = res
      slot.surfaceHeight = res
      slot.needsRedraw = true
      slot.resized = true
      if (foreground && slot.group?.covered != true) {
        queueRenderPass()
      }
    }
  }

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
      }
    }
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
    if (!ensureEglOnGlThread()) {
      notifyUnavailableOnGlThread()
      return
    }
    val prog = ensureProgramOnGlThread()
    if (prog == null) {
      notifyUnavailableOnGlThread()
      return
    }

    val nowMs = SystemClock.uptimeMillis()
    if (startTimeMs == 0L) startTimeMs = nowMs
    val elapsedSec = (nowMs - startTimeMs) * 0.001f

    var needsNextFrame = false
    for (slot in slots.values) {
      if (slot.eglSurface == EGL14.EGL_NO_SURFACE) continue
      if (slot.group?.covered == true) continue

      val frozen = osReducedMotion || slot.input.reducedMotion
      slot.rig.advance(frozen, nowMs)

      val due = slot.needsRedraw || (!frozen && isAnimationDue(slot, nowMs))
      if (due) {
        val ok = drawSlotOnGlThread(slot, prog, elapsedSec, frozen)
        if (ok) {
          slot.lastSwapMs = nowMs
          // The first swap after a resize still fills a buffer of the old size.
          slot.needsRedraw = slot.resized
          slot.resized = false
          if (slot.needsRedraw) needsNextFrame = true
        } else {
          slot.needsRedraw = true
          needsNextFrame = true
        }
      }
      if (!frozen) needsNextFrame = true
    }

    if (needsNextFrame) {
      scheduleChoreographerOnMain()
    } else {
      stopChoreographerOnMain()
    }
  }

  private fun isAnimationDue(slot: RenderSlot, nowMs: Long): Boolean {
    val elapsed = nowMs - slot.lastSwapMs
    if (slot.rig.isTransitioning()) return elapsed >= TRANSITION_INTERVAL_MS
    if (slot.rig.activeTrick != AdmiralStarTrick.NONE || slot.input.state != "idle") {
      return elapsed >= ACTIVE_INTERVAL_MS
    }
    return elapsed >= IDLE_INTERVAL_MS
  }

  private fun drawSlotOnGlThread(
    slot: RenderSlot,
    prog: ProgramHandle,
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

    GLES30.glUseProgram(prog.programId)
    GLES30.glBindVertexArray(vaoId)

    val input = slot.input
    val effectiveTime = if (frozen) 0f else timeSec
    val r = computeAdmiralRig(
      out = rigScratchOut,
      state = slot.rig.currentState,
      prevState = slot.rig.prevState,
      transBlend = if (frozen) 1f else slot.rig.transProgress,
      activity = input.activity,
      attentionTone = input.attentionTone,
      timeSec = effectiveTime,
      frozen = frozen,
      trick = if (frozen) AdmiralStarTrick.NONE else slot.rig.activeTrick,
      trickProgress = slot.rig.trickProgress,
      scratchCurr = rigScratchCurr,
      scratchPrev = rigScratchPrev,
    )
    val rgb = resolveAdmiralStarRgb(input.style.tone)

    GLES30.glUniform1f(prog.uTime, effectiveTime)
    GLES30.glUniform1f(prog.uFuzz, ADMIRAL_FUZZ)
    GLES30.glUniform1f(prog.uYaw, ADMIRAL_YAW)
    GLES30.glUniform1f(prog.uPitch, ADMIRAL_PITCH)
    GLES30.glUniform1i(prog.uState, admiralStateCode(input.state))
    GLES30.glUniform1i(prog.uAttentionTone, admiralAttentionToneCode(input.attentionTone))
    GLES30.glUniform1i(prog.uHat, admiralHatCode(input.style.hat))
    GLES30.glUniform1i(prog.uCape, admiralCapeCode(input.style.cape))
    GLES30.glUniform1i(prog.uMini, if (input.mini) 1 else 0)
    GLES30.glUniform1i(prog.uLightBg, if (input.lightBg) 1 else 0)
    GLES30.glUniform3f(prog.uBaseCol, rgb[0], rgb[1], rgb[2])
    GLES30.glUniform2f(prog.uFragOffset, 0f, (ADMIRAL_MAX_GL_SIZE - height).toFloat())
    GLES30.glUniform1i(prog.uLoopZero, 0)
    GLES30.glUniform4f(prog.uRig0, r.offX, r.offY, r.offZ, r.roll)
    GLES30.glUniform4f(prog.uRig1, r.scaleX, r.scaleY, r.scaleZ, r.yawAdd)
    GLES30.glUniform4f(prog.uRig2, r.pitchAdd, r.eyeX, r.eyeY, r.eyeBlink)
    GLES30.glUniform4f(prog.uRig3, r.wingFlapL, r.wingFlapR, r.hatBounce, r.supermanPose)
    GLES30.glUniform4f(prog.uRig4, r.fightPose, r.legStride, r.auraBoost, r.blushAdd)
    GLES30.glUniform1i(prog.uRigExprMode, r.exprMode)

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
      markFailed("eglGetDisplay returned EGL_NO_DISPLAY")
      return false
    }
    val version = IntArray(2)
    if (!EGL14.eglInitialize(display, version, 0, version, 1)) {
      markFailed("eglInitialize failed")
      return false
    }

    val config = chooseEglConfig(display, EGLExt.EGL_OPENGL_ES3_BIT_KHR)
      ?: chooseEglConfig(display, EGL14.EGL_OPENGL_ES2_BIT)
    if (config == null) {
      EGL14.eglTerminate(display)
      markFailed("No matching RGBA8 EGLConfig")
      return false
    }

    val contextAttribs = intArrayOf(
      EGL14.EGL_CONTEXT_CLIENT_VERSION, 3,
      EGL14.EGL_NONE,
    )
    val context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, contextAttribs, 0)
    if (context == null || context == EGL14.EGL_NO_CONTEXT) {
      EGL14.eglTerminate(display)
      markFailed("eglCreateContext(ES3) failed")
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
      markFailed("eglCreatePbufferSurface failed")
      return false
    }

    if (!EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)) {
      EGL14.eglDestroySurface(display, pbuffer)
      EGL14.eglDestroyContext(display, context)
      EGL14.eglTerminate(display)
      markFailed("eglMakeCurrent(pbuffer) failed")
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

  private fun ensureProgramOnGlThread(): ProgramHandle? {
    program?.let { return it }
    if (compileFailed) return null
    if (!EGL14.eglMakeCurrent(eglDisplay, pbufferSurface, pbufferSurface, eglContext)) {
      return null
    }

    val assets = try {
      val am = appContext.assets
      val vsSrc = am.open("admiral/vertex.glsl").bufferedReader(Charsets.UTF_8).use { it.readText() }
      val fsSrc = am.open("admiral/fragment.glsl").bufferedReader(Charsets.UTF_8).use { it.readText() }
      vsSrc to fsSrc
    } catch (e: Exception) {
      Log.e(TAG, "Failed to read Admiral shader assets", e)
      compileFailed = true
      glUnavailable = true
      return null
    }

    val compiled = compileProgramOnGlThread(assets.first, assets.second)
    if (compiled == null) {
      compileFailed = true
      glUnavailable = true
      return null
    }
    program = compiled
    return compiled
  }

  private fun compileProgramOnGlThread(vertexSource: String, fragmentSource: String): ProgramHandle? {
    val vs = compileShader(GLES30.GL_VERTEX_SHADER, vertexSource, "admiral-vs") ?: return null
    val fs = compileShader(GLES30.GL_FRAGMENT_SHADER, fragmentSource, "admiral-fs")
    if (fs == null) {
      GLES30.glDeleteShader(vs)
      return null
    }
    val prog = GLES30.glCreateProgram()
    if (prog == 0) {
      GLES30.glDeleteShader(vs)
      GLES30.glDeleteShader(fs)
      return null
    }
    GLES30.glAttachShader(prog, vs)
    GLES30.glAttachShader(prog, fs)
    GLES30.glLinkProgram(prog)
    GLES30.glDeleteShader(vs)
    GLES30.glDeleteShader(fs)

    val status = IntArray(1)
    GLES30.glGetProgramiv(prog, GLES30.GL_LINK_STATUS, status, 0)
    if (status[0] == 0) {
      Log.e(TAG, "Admiral program link failed: ${GLES30.glGetProgramInfoLog(prog)}")
      GLES30.glDeleteProgram(prog)
      return null
    }
    return ProgramHandle(prog)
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

  private fun markFailed(reason: String) {
    Log.e(TAG, reason)
    eglFailed = true
    glUnavailable = true
  }

  private fun notifyUnavailableOnGlThread() {
    stopChoreographerOnMain()
    for (slot in slots.values) {
      mainHandler.post(slot.onUnavailable)
    }
  }

  private class RenderSlot(
    val id: Long,
    val group: AdmiralRenderGroup?,
    var input: AdmiralAvatarInput,
    val rig: AdmiralRigController,
    val onUnavailable: () -> Unit,
    var surfaceTexture: SurfaceTexture? = null,
    var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE,
    var surfaceWidth: Int = 0,
    var surfaceHeight: Int = 0,
    var lastSwapMs: Long = 0L,
    var needsRedraw: Boolean = true,
    var resized: Boolean = false,
  )

  private class ProgramHandle(val programId: Int) {
    val uTime = GLES30.glGetUniformLocation(programId, "uTime")
    val uFuzz = GLES30.glGetUniformLocation(programId, "uFuzz")
    val uYaw = GLES30.glGetUniformLocation(programId, "uYaw")
    val uPitch = GLES30.glGetUniformLocation(programId, "uPitch")
    val uState = GLES30.glGetUniformLocation(programId, "uState")
    val uAttentionTone = GLES30.glGetUniformLocation(programId, "uAttentionTone")
    val uHat = GLES30.glGetUniformLocation(programId, "uHat")
    val uCape = GLES30.glGetUniformLocation(programId, "uCape")
    val uMini = GLES30.glGetUniformLocation(programId, "uMini")
    val uLightBg = GLES30.glGetUniformLocation(programId, "uLightBg")
    val uBaseCol = GLES30.glGetUniformLocation(programId, "uBaseCol")
    val uFragOffset = GLES30.glGetUniformLocation(programId, "uFragOffset")
    val uLoopZero = GLES30.glGetUniformLocation(programId, "uLoopZero")
    val uRig0 = GLES30.glGetUniformLocation(programId, "uRig0")
    val uRig1 = GLES30.glGetUniformLocation(programId, "uRig1")
    val uRig2 = GLES30.glGetUniformLocation(programId, "uRig2")
    val uRig3 = GLES30.glGetUniformLocation(programId, "uRig3")
    val uRig4 = GLES30.glGetUniformLocation(programId, "uRig4")
    val uRigExprMode = GLES30.glGetUniformLocation(programId, "uRigExprMode")
  }

  companion object {
    private const val TAG = "AdmiralSharedRenderer"
    private const val TRANSITION_INTERVAL_MS = 16L
    private const val ACTIVE_INTERVAL_MS = 33L
    private const val IDLE_INTERVAL_MS = 50L

    @Volatile
    private var instance: AdmiralSharedRenderer? = null

    fun getInstance(context: Context): AdmiralSharedRenderer {
      instance?.let { return it }
      synchronized(this) {
        instance?.let { return it }
        val created = AdmiralSharedRenderer(context.applicationContext)
        instance = created
        return created
      }
    }

    internal fun computeRenderResolution(viewWidth: Int, viewHeight: Int, density: Float): Int {
      val pixels = max(viewWidth, viewHeight)
      if (pixels <= 0) return 96
      val dp = pixels / density.coerceAtLeast(1f)
      val maxCap = if (dp >= 80f) 240 else 128
      val samples = ceil(dp * 2f).toInt()
      return minOf(pixels, samples.coerceIn(64, maxCap), ADMIRAL_MAX_GL_SIZE)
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
