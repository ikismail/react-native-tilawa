import AVFoundation
import CryptoKit
import ExpoModulesCore

/// Native side of react-native-tilawa on iOS.
///
/// - A microphone stream built on AVAudioEngine. The session runs `.playAndRecord` in `.measurement` mode, which turns
///   off the voice-processing chain (echo cancellation, noise suppression, AGC), matching what Tilawa's web `listen()`
///   asks the browser for. The hardware usually stays at 44.1/48 kHz, so an AVAudioConverter turns every tap buffer into
///   mono Float32 at the requested rate (16 kHz by default) before it is sent to JS.
/// - A streaming sha256 of a file, for checking downloaded models without reading them into JS.
/// - Process memory and CPU time, for the benchmark screen.
public class TilawaModule: Module {
  private let engine = AVAudioEngine()
  private var converter: AVAudioConverter?
  private var outFormat: AVAudioFormat?
  private var targetRate: Double = 16_000
  private var tapFrames: AVAudioFrameCount = 2048
  private var running = false
  private var interrupted = false
  private var observers: [NSObjectProtocol] = []
  private let queue = DispatchQueue(label: "react-native-tilawa.mic")

  public func definition() -> ModuleDefinition {
    Name("Tilawa")

    Events("onAudio", "onLevel", "onStateChange", "onError")

    AsyncFunction("getPermissionsAsync") { (promise: Promise) in
      promise.resolve(Self.permissionResponse(Self.recordPermission()))
    }

    AsyncFunction("requestPermissionsAsync") { (promise: Promise) in
      Self.requestRecordPermission { granted in
        promise.resolve(Self.permissionResponse(granted ? "granted" : "denied"))
      }
    }

    AsyncFunction("startAsync") { (options: StartOptions) -> [String: Any] in
      try self.start(options)
      return ["sampleRate": self.targetRate, "deviceSampleRate": self.engine.inputNode.outputFormat(forBus: 0).sampleRate]
    }

    AsyncFunction("stopAsync") {
      self.stop(reason: "stopped")
    }

    Function("isRecording") { () -> Bool in
      return self.running
    }

    AsyncFunction("sha256FileAsync") { (uri: String) -> String in
      return try Self.sha256(of: uri)
    }

    Function("getMemoryUsage") { () -> [String: Double] in
      return Self.memoryUsage()
    }

    Function("getCpuTimeMs") { () -> Double in
      var usage = rusage()
      getrusage(RUSAGE_SELF, &usage)
      let user = Double(usage.ru_utime.tv_sec) * 1000 + Double(usage.ru_utime.tv_usec) / 1000
      let sys = Double(usage.ru_stime.tv_sec) * 1000 + Double(usage.ru_stime.tv_usec) / 1000
      return user + sys
    }

    OnDestroy {
      self.stop(reason: "destroyed")
    }
  }

  // MARK: - Microphone

  private func start(_ options: StartOptions) throws {
    if running { stop(reason: "restarted") }
    guard Self.recordPermission() == "granted" else {
      throw MicrophoneException("denied", "Microphone permission is not granted. Call requestPermissionsAsync() first.")
    }
    targetRate = options.sampleRate
    tapFrames = AVAudioFrameCount(max(256, options.bufferFrames))

    let session = AVAudioSession.sharedInstance()
    var categoryOptions: AVAudioSession.CategoryOptions = [.defaultToSpeaker]
    if options.allowBluetooth { categoryOptions.insert(.allowBluetooth) }
    do {
      try session.setCategory(.playAndRecord, mode: .measurement, options: categoryOptions)
      try? session.setPreferredSampleRate(options.sampleRate)
      try? session.setPreferredIOBufferDuration(0.02)
      try session.setActive(true, options: [])
    } catch {
      throw MicrophoneException("unavailable", "Could not configure the audio session: \(error.localizedDescription)")
    }
    guard session.isInputAvailable else {
      throw MicrophoneException("unavailable", "No audio input is available.")
    }
    observe()
    try startEngine()
    running = true
    interrupted = false
    sendEvent("onStateChange", ["state": "recording"])
  }

  private func startEngine() throws {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    let inFormat = input.outputFormat(forBus: 0)
    guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
      throw MicrophoneException("unavailable", "The audio input reports no format (\(inFormat)).")
    }
    guard let out = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: targetRate, channels: 1, interleaved: false),
          let conv = AVAudioConverter(from: inFormat, to: out) else {
      throw MicrophoneException("unavailable", "Cannot convert \(inFormat) to \(targetRate) Hz mono.")
    }
    // Phone mics are mono; for a multichannel input (some USB interfaces) take the first channel.
    if inFormat.channelCount > 1 {
      conv.channelMap = [0]
    }
    outFormat = out
    converter = conv
    input.installTap(onBus: 0, bufferSize: tapFrames, format: inFormat) { [weak self] buffer, _ in
      self?.handle(buffer)
    }
    engine.prepare()
    do {
      try engine.start()
    } catch {
      input.removeTap(onBus: 0)
      throw MicrophoneException("unavailable", "Could not start the audio engine: \(error.localizedDescription)")
    }
  }

  private func handle(_ buffer: AVAudioPCMBuffer) {
    guard let converter = converter, let out = outFormat else { return }
    let ratio = out.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
    guard let converted = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: capacity) else { return }
    var fed = false
    var error: NSError?
    let status = converter.convert(to: converted, error: &error) { _, inputStatus in
      if fed {
        inputStatus.pointee = .noDataNow
        return nil
      }
      fed = true
      inputStatus.pointee = .haveData
      return buffer
    }
    if status == .error {
      sendEvent("onError", ["message": "Audio conversion failed: \(error?.localizedDescription ?? "unknown")"])
      return
    }
    let n = Int(converted.frameLength)
    guard n > 0, let ch = converted.floatChannelData?[0] else { return }

    var sum: Float = 0
    var peak: Float = 0
    for i in 0..<n {
      let s = ch[i]
      sum += s * s
      peak = max(peak, abs(s))
    }
    let rms = sqrt(sum / Float(n))
    let db = rms > 0 ? 20 * log10(rms) : -160
    let peakDb = peak > 0 ? 20 * log10(peak) : -160

    let data = Data(bytes: ch, count: n * MemoryLayout<Float>.size)
    sendEvent("onAudio", [
      "data": data.base64EncodedString(),
      "frames": n,
      "sampleRate": out.sampleRate,
    ])
    sendEvent("onLevel", ["db": Double(db), "peakDb": Double(peakDb)])
  }

  private func stop(reason: String) {
    let was = running
    running = false
    interrupted = false
    engine.inputNode.removeTap(onBus: 0)
    if engine.isRunning { engine.stop() }
    converter = nil
    unobserve()
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    if was { sendEvent("onStateChange", ["state": "stopped", "reason": reason]) }
  }

  // MARK: - Interruptions and route changes

  private func observe() {
    unobserve()
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
      self?.onInterruption(note)
    })
    observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] note in
      self?.onRouteChange(note)
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
      self?.restart(reason: "mediaServicesReset")
    })
    observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
      self?.restart(reason: "configurationChange")
    })
  }

  private func unobserve() {
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    observers.removeAll()
  }

  private func onInterruption(_ note: Notification) {
    guard running,
          let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
    switch type {
    case .began:
      interrupted = true
      engine.inputNode.removeTap(onBus: 0)
      if engine.isRunning { engine.stop() }
      sendEvent("onStateChange", ["state": "interrupted", "reason": "interruption"])
    case .ended:
      let optionsRaw = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume)
      // A recorder resumes either way: the user started it and is still on the screen. The flag only says whether the
      // other app expects it.
      _ = shouldResume
      restart(reason: "interruptionEnded")
    @unknown default:
      break
    }
  }

  private func onRouteChange(_ note: Notification) {
    guard running, let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
          let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }
    let name: String
    switch reason {
    case .newDeviceAvailable: name = "newDeviceAvailable"
    case .oldDeviceUnavailable: name = "oldDeviceUnavailable"
    case .categoryChange: name = "categoryChange"
    case .override: name = "override"
    case .routeConfigurationChange: name = "routeConfigurationChange"
    default: name = "other"
    }
    let input = AVAudioSession.sharedInstance().currentRoute.inputs.first
    sendEvent("onStateChange", [
      "state": interrupted ? "interrupted" : "recording",
      "reason": "routeChange",
      "route": name,
      "input": input?.portName ?? "none",
    ])
  }

  private func restart(reason: String) {
    queue.async { [weak self] in
      guard let self = self, self.running else { return }
      do {
        try AVAudioSession.sharedInstance().setActive(true, options: [])
        if self.engine.isRunning { self.engine.stop() }
        try self.startEngine()
        self.interrupted = false
        self.sendEvent("onStateChange", ["state": "recording", "reason": reason])
      } catch {
        self.interrupted = true
        self.sendEvent("onStateChange", ["state": "interrupted", "reason": reason])
        self.sendEvent("onError", ["message": "Could not resume the microphone after \(reason): \(error.localizedDescription)"])
      }
    }
  }

  // MARK: - Permissions

  private static func recordPermission() -> String {
    if #available(iOS 17.0, *) {
      switch AVAudioApplication.shared.recordPermission {
      case .granted: return "granted"
      case .denied: return "denied"
      default: return "undetermined"
      }
    }
    switch AVAudioSession.sharedInstance().recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  private static func requestRecordPermission(_ done: @escaping (Bool) -> Void) {
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: done)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(done)
    }
  }

  private static func permissionResponse(_ status: String) -> [String: Any] {
    return [
      "status": status,
      "granted": status == "granted",
      "canAskAgain": status == "undetermined",
      "expires": "never",
    ]
  }

  // MARK: - Files and process stats

  private static func sha256(of uri: String) throws -> String {
    let url = uri.hasPrefix("file://") ? URL(string: uri)! : URL(fileURLWithPath: uri)
    guard let handle = try? FileHandle(forReadingFrom: url) else {
      throw Exception(name: "ENOENT", description: "Cannot open \(uri)")
    }
    defer { try? handle.close() }
    var hasher = SHA256()
    while true {
      let chunk = handle.readData(ofLength: 1 << 20)
      if chunk.isEmpty { break }
      hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  private static func memoryUsage() -> [String: Double] {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard kr == KERN_SUCCESS else { return [:] }
    return [
      "footprint": Double(info.phys_footprint),
      "resident": Double(info.resident_size),
    ]
  }
}

struct StartOptions: Record {
  @Field var sampleRate: Double = 16_000
  /// Frames per hardware tap buffer, at the device rate. 2048 at 48 kHz is about 43 ms.
  @Field var bufferFrames: Int = 2048
  @Field var allowBluetooth: Bool = false
}

/// Rejects with code `ERR_MICROPHONE_DENIED` or `ERR_MICROPHONE_UNAVAILABLE`.
func MicrophoneException(_ kind: String, _ message: String) -> Exception {
  return Exception(name: "MicrophoneException", description: message, code: "ERR_MICROPHONE_\(kind.uppercased())")
}
