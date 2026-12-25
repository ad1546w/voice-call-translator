import AVFoundation
import CallKit
import ExpoModulesCore
import Foundation

public class LinguaAudioModule: Module {
  private lazy var callEngine = LinguaCallAudioEngine(
    onMicAudio: { [weak self] base64Pcm, rms in
      self?.sendEvent("onMicAudio", [
        "pcmBase64": base64Pcm,
        "rms": rms
      ])
    },
    onSystemCallEvent: { [weak self] payload in
      self?.sendEvent("onSystemCallEvent", payload)
    }
  )

  public func definition() -> ModuleDefinition {
    Name("LinguaAudio")

    Events("onMicAudio", "onSystemCallEvent")

    AsyncFunction("startCallAudio") { (callId: String, handle: String, useCallKit: Bool, defaultToSpeaker: Bool) in
      try self.callEngine.start(
        callId: callId,
        handle: handle,
        useCallKit: useCallKit,
        defaultToSpeaker: defaultToSpeaker
      )
    }

    AsyncFunction("reportCallConnected") {
      self.callEngine.reportCallConnected()
    }

    AsyncFunction("stopCallAudio") {
      self.callEngine.stop()
    }

    Function("playPcm24kBase64") { (pcmBase64: String) in
      self.callEngine.enqueuePcm24kBase64(pcmBase64)
    }

    Function("clearPlayback") {
      self.callEngine.clearPlayback()
    }

    Function("setMuted") { (muted: Bool) in
      self.callEngine.setMuted(muted)
    }

    AsyncFunction("setSpeakerphone") { (enabled: Bool) in
      try self.callEngine.setSpeakerphone(enabled)
    }
  }
}

private final class LinguaCallAudioEngine: NSObject, CXProviderDelegate {
  private let audioQueue = DispatchQueue(label: "com.linguacall.audio.queue")
  private let captureLock = NSLock()
  private let onMicAudio: (String, Double) -> Void
  private let onSystemCallEvent: ([String: Any]) -> Void

  private var engine: AVAudioEngine?
  private var playerNode: AVAudioPlayerNode?
  private var isRunning = false
  private var isMuted = false
  private var speakerEnabled = false
  private var pendingSamples: [Int16] = []

  // CallKit objects for lock-screen keepalive & native call audio priority
  private let callController = CXCallController()
  private var provider: CXProvider?
  private var activeCallUUID: UUID?

  private let targetCaptureRate: Double = 16000.0
  private let captureFrameSamples: Int = 320 // 20ms @ 16kHz

  private let playbackFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32,
    sampleRate: 24000,
    channels: 1,
    interleaved: false
  )!

  init(
    onMicAudio: @escaping (String, Double) -> Void,
    onSystemCallEvent: @escaping ([String: Any]) -> Void
  ) {
    self.onMicAudio = onMicAudio
    self.onSystemCallEvent = onSystemCallEvent
    super.init()

    let config = CXProviderConfiguration()
    config.supportsVideo = false
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.phoneNumber, .generic]
    config.includesCallsInRecents = true

    let cxProvider = CXProvider(configuration: config)
    cxProvider.setDelegate(self, queue: nil)
    self.provider = cxProvider

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAudioRouteChange(_:)),
      name: AVAudioSession.routeChangeNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleEngineConfigChange(_:)),
      name: .AVAudioEngineConfigurationChange,
      object: nil
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  private func ensureMicrophonePermission() throws {
    let session = AVAudioSession.sharedInstance()
    switch session.recordPermission {
    case .granted:
      return
    case .denied:
      throw NSError(
        domain: "LinguaAudio",
        code: -2,
        userInfo: [
          NSLocalizedDescriptionKey: "麦克风权限被拒绝，请在 iPhone「设置 → LinguaCall」中开启麦克风权限。"
        ]
      )
    case .undetermined:
      let semaphore = DispatchSemaphore(value: 0)
      var granted = false
      session.requestRecordPermission { ok in
        granted = ok
        semaphore.signal()
      }
      semaphore.wait()
      if !granted {
        throw NSError(
          domain: "LinguaAudio",
          code: -2,
          userInfo: [
            NSLocalizedDescriptionKey: "未授予麦克风权限，无法采集语音。"
          ]
        )
      }
    @unknown default:
      return
    }
  }

  func start(callId: String, handle: String, useCallKit: Bool, defaultToSpeaker: Bool) throws {
    try ensureMicrophonePermission()

    try audioQueue.sync {
      self.stopLocked()
      self.isMuted = false
      self.speakerEnabled = defaultToSpeaker
      self.pendingSamples.removeAll(keepingCapacity: true)

      try self.configureAudioSession(defaultToSpeaker: defaultToSpeaker)

      if useCallKit {
        let uuid = UUID(uuidString: callId) ?? UUID()
        self.activeCallUUID = uuid
        let cxHandle = CXHandle(type: .phoneNumber, value: handle)
        let action = CXStartCallAction(call: uuid, handle: cxHandle)
        let transaction = CXTransaction(action: action)
        self.callController.request(transaction) { error in
          if let error = error {
            NSLog("[LinguaAudio] CallKit startCall error: \(error.localizedDescription)")
          }
        }
        self.provider?.reportOutgoingCall(with: uuid, startedConnectingAt: Date())
      }

      try self.startAudioEngineLocked()
    }
  }

  func reportCallConnected() {
    audioQueue.async {
      if let uuid = self.activeCallUUID {
        self.provider?.reportOutgoingCall(with: uuid, connectedAt: Date())
      }
    }
  }

  func stop() {
    audioQueue.async {
      self.stopLocked()
    }
  }

  func setMuted(_ muted: Bool) {
    captureLock.lock()
    self.isMuted = muted
    captureLock.unlock()
  }

  func setSpeakerphone(_ enabled: Bool) throws {
    try audioQueue.sync {
      self.speakerEnabled = enabled
      let session = AVAudioSession.sharedInstance()
      try session.overrideOutputAudioPort(enabled ? .speaker : .none)
      if self.isRunning, let engine = self.engine, !engine.isRunning {
        try? engine.start()
        self.playerNode?.play()
      }
    }
  }

  func enqueuePcm24kBase64(_ base64String: String) {
    guard let data = Data(base64Encoded: base64String), data.count >= 2 else {
      return
    }

    audioQueue.async {
      guard self.isRunning, let player = self.playerNode else { return }
      if let engine = self.engine, !engine.isRunning {
        try? engine.start()
      }
      let frameCount = UInt32(data.count / 2)
      guard
        let pcmBuffer = AVAudioPCMBuffer(
          pcmFormat: self.playbackFormat,
          frameCapacity: frameCount
        ),
        let floatChannel = pcmBuffer.floatChannelData?[0]
      else {
        return
      }

      pcmBuffer.frameLength = frameCount
      data.withUnsafeBytes { rawBuf in
        let int16Ptr = rawBuf.bindMemory(to: Int16.self)
        for i in 0..<Int(frameCount) {
          floatChannel[i] = Float(Int16(littleEndian: int16Ptr[i])) / 32768.0
        }
      }

      if !player.isPlaying {
        player.play()
      }
      player.scheduleBuffer(pcmBuffer, completionHandler: nil)
    }
  }

  func clearPlayback() {
    audioQueue.async {
      guard let player = self.playerNode else { return }
      player.stop()
      if self.isRunning {
        player.play()
      }
    }
  }

  private func configureAudioSession(defaultToSpeaker: Bool) throws {
    let session = AVAudioSession.sharedInstance()
    var options: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
    if defaultToSpeaker {
      options.insert(.defaultToSpeaker)
    }
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
    try session.setPreferredSampleRate(48000)
    try session.setPreferredIOBufferDuration(0.02)
    try session.setActive(true)
    if defaultToSpeaker {
      try? session.overrideOutputAudioPort(.speaker)
    }
  }

  private func startAudioEngineLocked() throws {
    let audioEngine = AVAudioEngine()
    let player = AVAudioPlayerNode()

    audioEngine.attach(player)
    audioEngine.connect(player, to: audioEngine.mainMixerNode, format: self.playbackFormat)
    // Touch mainMixerNode -> outputNode to ensure full render graph is initialized
    _ = audioEngine.outputNode

    let inputNode = audioEngine.inputNode
    // Passing format: nil automatically tracks hardware native input format cleanly on all iPhones
    inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
      self?.processCapturedBufferSync(buffer)
    }

    self.engine = audioEngine
    self.playerNode = player

    audioEngine.prepare()
    try audioEngine.start()
    player.play()
    self.captureLock.lock()
    self.isRunning = true
    self.captureLock.unlock()
  }

  /**
   * Pure Swift linear downsampler executed synchronously inside the audio tap callback
   * (so AVAudioPCMBuffer memory is never read after reuse): converts any hardware Float32
   * input buffer (e.g. 48kHz/44.1kHz) into 16kHz 16-bit signed mono PCM frames (20ms / 320 samples).
   */
  private func processCapturedBufferSync(_ inputBuffer: AVAudioPCMBuffer) {
    let frameLen = Int(inputBuffer.frameLength)
    guard frameLen > 0, let channelData = inputBuffer.floatChannelData?[0] else {
      return
    }

    let inRate = inputBuffer.format.sampleRate
    guard inRate > 0 else { return }

    self.captureLock.lock()
    guard self.isRunning, !self.isMuted else {
      self.captureLock.unlock()
      return
    }

    let ratio = inRate / self.targetCaptureRate
    var readPos: Double = 0.0
    var sumSq: Double = 0.0
    var producedCount: Int = 0

    while readPos < Double(frameLen) {
      let idx0 = Int(readPos)
      let idx1 = min(idx0 + 1, frameLen - 1)
      let frac = Float(readPos - Double(idx0))
      let sample = channelData[idx0] + (channelData[idx1] - channelData[idx0]) * frac
      let dSample = Double(sample)
      sumSq += dSample * dSample
      producedCount += 1

      let clamped = max(-1.0, min(1.0, sample))
      let int16Sample: Int16 = clamped < 0
        ? Int16(max(-32768, Int(round(clamped * 32768.0))))
        : Int16(min(32767, Int(round(clamped * 32767.0))))
      self.pendingSamples.append(int16Sample)
      readPos += ratio
    }

    let rms = sqrt(sumSq / Double(max(1, producedCount)))
    var readyFrames: [String] = []

    while self.pendingSamples.count >= self.captureFrameSamples {
      let frame = Array(self.pendingSamples.prefix(self.captureFrameSamples))
      self.pendingSamples.removeFirst(self.captureFrameSamples)

      let b64 = frame.withUnsafeBytes { rawPtr -> String in
        guard let base = rawPtr.baseAddress else { return "" }
        return Data(bytes: base, count: rawPtr.count).base64EncodedString()
      }
      if !b64.isEmpty {
        readyFrames.append(b64)
      }
    }
    self.captureLock.unlock()

    for b64 in readyFrames {
      self.onMicAudio(b64, rms)
    }
  }

  @objc private func handleAudioRouteChange(_ notification: Notification) {
    audioQueue.async {
      guard self.isRunning, let engine = self.engine else { return }
      if !engine.isRunning {
        try? engine.start()
        self.playerNode?.play()
      }
    }
  }

  @objc private func handleEngineConfigChange(_ notification: Notification) {
    audioQueue.async {
      guard self.isRunning else { return }
      if let engine = self.engine {
        engine.inputNode.removeTap(onBus: 0)
        self.playerNode?.stop()
        engine.stop()
      }
      self.engine = nil
      self.playerNode = nil
      do {
        try self.configureAudioSession(defaultToSpeaker: self.speakerEnabled)
        try self.startAudioEngineLocked()
      } catch {
        NSLog("[LinguaAudio] Failed to restart engine after config change: \(error.localizedDescription)")
      }
    }
  }

  private func stopLocked() {
    self.captureLock.lock()
    self.isRunning = false
    self.pendingSamples.removeAll(keepingCapacity: false)
    self.captureLock.unlock()

    if let engine = self.engine {
      engine.inputNode.removeTap(onBus: 0)
      self.playerNode?.stop()
      engine.stop()
    }
    self.engine = nil
    self.playerNode = nil

    if let uuid = self.activeCallUUID {
      self.activeCallUUID = nil
      let endAction = CXEndCallAction(call: uuid)
      let transaction = CXTransaction(action: endAction)
      self.callController.request(transaction) { _ in }
    }

    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  // MARK: - CXProviderDelegate

  func providerDidReset(_ provider: CXProvider) {
    stop()
  }

  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    self.onSystemCallEvent(["type": "hangup"])
    stop()
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    setMuted(action.isMuted)
    self.onSystemCallEvent(["type": "mute", "muted": action.isMuted])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    audioQueue.async {
      if self.isRunning, let engine = self.engine, !engine.isRunning {
        try? engine.start()
        self.playerNode?.play()
      }
    }
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    // Call ended or interrupted by system
  }
}
