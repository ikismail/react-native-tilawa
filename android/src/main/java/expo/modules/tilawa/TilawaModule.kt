package expo.modules.tilawa

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.net.Uri
import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sqrt

class StartOptions : Record {
  @Field var sampleRate: Double = 16000.0

  /** Frames per read. 1600 at 16 kHz is 100 ms. */
  @Field var bufferFrames: Int = 1600

  /** "voice_recognition" (default), "unprocessed" or "mic". */
  @Field var source: String = "voice_recognition"
}

class MicrophoneException(reason: String, message: String) :
  CodedException("ERR_MICROPHONE_${reason.uppercase()}", message, null)

/**
 * Native side of react-native-tilawa on Android.
 *
 * - A microphone stream on AudioRecord: mono PCM float at the requested rate (16 kHz by default, which every Android
 *   device must support for capture). The source is VOICE_RECOGNITION, which the CDD requires to have no AGC or noise
 *   suppression, and any echo canceller, noise suppressor or AGC effect attached to the session is switched off.
 *   UNPROCESSED is available where the device supports it.
 * - A streaming sha256 of a file, for checking downloaded models without reading them into JS.
 * - Process memory and CPU time, for the benchmark screen.
 */
class TilawaModule : Module() {
  @Volatile private var record: AudioRecord? = null
  @Volatile private var running = false
  private var thread: Thread? = null
  private var silenced = false
  private var recordingCallback: AudioManager.AudioRecordingCallback? = null
  private var routingListener: AudioRecord.OnRoutingChangedListener? = null
  private val mainHandler = Handler(Looper.getMainLooper())

  private val context: Context
    get() = appContext.reactContext ?: throw MicrophoneException("unavailable", "No React context")

  override fun definition() = ModuleDefinition {
    Name("Tilawa")

    Events("onAudio", "onLevel", "onStateChange", "onError")

    AsyncFunction("getPermissionsAsync") { promise: Promise ->
      Permissions.getPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.RECORD_AUDIO)
    }

    AsyncFunction("requestPermissionsAsync") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.RECORD_AUDIO)
    }

    AsyncFunction("startAsync") { options: StartOptions ->
      start(options)
    }

    AsyncFunction("stopAsync") {
      stop("stopped")
    }

    Function("isRecording") {
      running
    }

    AsyncFunction("sha256FileAsync") { uri: String ->
      sha256(uri)
    }

    Function("getMemoryUsage") {
      val mi = Debug.MemoryInfo()
      Debug.getMemoryInfo(mi)
      val rt = Runtime.getRuntime()
      mapOf(
        "pss" to mi.totalPss * 1024.0,
        "nativeHeap" to Debug.getNativeHeapAllocatedSize().toDouble(),
        "javaHeap" to (rt.totalMemory() - rt.freeMemory()).toDouble(),
        "footprint" to mi.totalPss * 1024.0
      )
    }

    Function("getCpuTimeMs") {
      Process.getElapsedCpuTime().toDouble()
    }

    OnDestroy {
      stop("destroyed")
    }
  }

  @SuppressLint("MissingPermission")
  private fun start(options: StartOptions): Map<String, Any> {
    if (running) stop("restarted")
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      throw MicrophoneException("denied", "Microphone permission is not granted. Call requestPermissionsAsync() first.")
    }
    val rate = options.sampleRate.toInt()
    val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val source = when (options.source) {
      "unprocessed" ->
        if (audioManager.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true") {
          MediaRecorder.AudioSource.UNPROCESSED
        } else {
          MediaRecorder.AudioSource.VOICE_RECOGNITION
        }
      "mic" -> MediaRecorder.AudioSource.MIC
      else -> MediaRecorder.AudioSource.VOICE_RECOGNITION
    }
    val minBytes = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
    if (minBytes <= 0) {
      throw MicrophoneException("unavailable", "This device cannot record $rate Hz mono float PCM (getMinBufferSize=$minBytes)")
    }
    val frames = max(160, options.bufferFrames)
    val bufferBytes = max(minBytes, frames * 4 * 4)
    val rec = try {
      AudioRecord.Builder()
        .setAudioSource(source)
        .setAudioFormat(
          AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setSampleRate(rate)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .build()
        )
        .setBufferSizeInBytes(bufferBytes)
        .build()
    } catch (e: Exception) {
      throw MicrophoneException("unavailable", "Could not create AudioRecord: ${e.message}")
    }
    if (rec.state != AudioRecord.STATE_INITIALIZED) {
      rec.release()
      throw MicrophoneException("unavailable", "AudioRecord did not initialize (is another app recording?)")
    }
    disableEffects(rec.audioSessionId)

    try {
      rec.startRecording()
    } catch (e: Exception) {
      rec.release()
      throw MicrophoneException("unavailable", "Could not start recording: ${e.message}")
    }
    if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      rec.release()
      throw MicrophoneException("unavailable", "The microphone is in use by another app")
    }

    record = rec
    running = true
    silenced = false
    watch(audioManager, rec)

    val actualRate = rec.sampleRate.toDouble()
    thread = Thread({ readLoop(rec, frames, actualRate) }, "react-native-tilawa-mic").also {
      it.priority = Thread.MAX_PRIORITY
      it.start()
    }
    sendEvent("onStateChange", mapOf("state" to "recording"))
    return mapOf("sampleRate" to actualRate, "deviceSampleRate" to actualRate, "source" to source)
  }

  private fun readLoop(rec: AudioRecord, frames: Int, rate: Double) {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    val buf = FloatArray(frames)
    val bytes = ByteBuffer.allocate(frames * 4).order(ByteOrder.LITTLE_ENDIAN)
    while (running) {
      val n = rec.read(buf, 0, frames, AudioRecord.READ_BLOCKING)
      if (n < 0) {
        if (running) sendEvent("onError", mapOf("message" to "AudioRecord.read failed: $n"))
        break
      }
      if (n == 0) continue
      var sum = 0.0
      var peak = 0f
      bytes.clear()
      for (i in 0 until n) {
        val s = buf[i]
        sum += (s * s).toDouble()
        peak = max(peak, abs(s))
        bytes.putFloat(s)
      }
      val rms = sqrt(sum / n)
      val db = if (rms > 0) 20 * log10(rms) else -160.0
      val peakDb = if (peak > 0) 20 * log10(peak.toDouble()) else -160.0
      val b64 = Base64.encodeToString(bytes.array(), 0, n * 4, Base64.NO_WRAP)
      sendEvent("onAudio", mapOf("data" to b64, "frames" to n, "sampleRate" to rate))
      sendEvent("onLevel", mapOf("db" to db, "peakDb" to peakDb))
    }
  }

  private fun disableEffects(sessionId: Int) {
    // VOICE_RECOGNITION should already be clean; some OEMs attach effects anyway.
    try {
      if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(sessionId)?.let { it.enabled = false; it.release() }
      if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(sessionId)?.let { it.enabled = false; it.release() }
      if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(sessionId)?.let { it.enabled = false; it.release() }
    } catch (_: Exception) {
    }
  }

  /** Calls, assistants and other apps can silence our capture (API 29+), and the input device can change. */
  private fun watch(audioManager: AudioManager, rec: AudioRecord) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val cb = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
          val mine = configs.firstOrNull { it.clientAudioSessionId == rec.audioSessionId } ?: return
          if (mine.isClientSilenced != silenced) {
            silenced = mine.isClientSilenced
            sendEvent(
              "onStateChange",
              mapOf("state" to if (silenced) "interrupted" else "recording", "reason" to if (silenced) "interruption" else "interruptionEnded")
            )
          }
        }
      }
      audioManager.registerAudioRecordingCallback(cb, mainHandler)
      recordingCallback = cb
    }
    val rl = AudioRecord.OnRoutingChangedListener { r ->
      sendEvent(
        "onStateChange",
        mapOf(
          "state" to if (silenced) "interrupted" else "recording",
          "reason" to "routeChange",
          "input" to (r.routedDevice?.productName?.toString() ?: "none")
        )
      )
    }
    rec.addOnRoutingChangedListener(rl, mainHandler)
    routingListener = rl
  }

  private fun stop(reason: String) {
    val was = running
    running = false
    val rec = record
    record = null
    try {
      rec?.stop()
    } catch (_: Exception) {
    }
    thread?.join(500)
    thread = null
    routingListener?.let { rec?.removeOnRoutingChangedListener(it) }
    routingListener = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      recordingCallback?.let {
        (appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.unregisterAudioRecordingCallback(it)
      }
    }
    recordingCallback = null
    rec?.release()
    if (was) sendEvent("onStateChange", mapOf("state" to "stopped", "reason" to reason))
  }

  private fun sha256(uri: String): String {
    val file = if (uri.startsWith("file://")) File(Uri.parse(uri).path!!) else File(uri)
    if (!file.exists()) throw CodedException("ENOENT", "Cannot open $uri", null)
    val md = MessageDigest.getInstance("SHA-256")
    FileInputStream(file).use { input ->
      val buf = ByteArray(1 shl 20)
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        md.update(buf, 0, n)
      }
    }
    return md.digest().joinToString("") { "%02x".format(it) }
  }
}
