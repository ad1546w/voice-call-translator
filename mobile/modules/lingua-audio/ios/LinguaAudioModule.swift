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

    AsyncFunction("startCallAudio") { (callId: String, handle: String, useCallKit: Bool) in
      try self.callEngine.start(callId: callId, handle: handle, useCallKit: useCallKit)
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
  private let onMicAudio: (String, Double) -> Void
  private let onSystemCallEvent: ([String: Any]) -> Void

  private var engine: AVAudioEngine?
  private var playerNode: AVAudioPlayerNode?
  private var converter: AVAudioConverter?
  private var isRunning = false
  private var isMuted = false

  // CallKit objects for lock-screen keepalive & native call audio priority
  private let callController = CXCallController()
  private var provider: CXProvider?
  private var activeCallUUID: UUID?

  private let captureFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16,
    sampleRate: 16000,
    channels: 1,
    interleaved: true
  )!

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
  }

  func start(callId: String, handle: String, useCallKit: Bool) throws {
    try audioQueue.sync {
      self.stopLocked()
      self.isMuted = false
      try self.configureAudioSession()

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
    audioQueue.async {
      self.isMuted = muted
    }
  }

  func setSpeakerphone(_ enabled: Bool) throws {
    try audioQueue.sync {
      let session = AVAudioSession.sharedInstance()
      try session.overrideOutputAudioPort(enabled ? .speaker : .none)
    }
  }

  func enqueuePcm24kBase64(_ base64String: String) {
    guard let data = Data(base64Encoded: base64String), data.count >= 2 else {
      return
    }

    audioQueue.async {
      guard self.isRunning, let player = self.playerNode else { return }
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

  private func configureAudioSession() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(
      .playAndRecord,
      mode: .voiceChat,
      options: [.allowBluetooth, .allowBluetoothA2DP]
    )
    try session.setPreferredSampleRate(48000)
    try session.setPreferredIOBufferDuration(0.02)
    try session.setActive(true)
  }

  private func startAudioEngineLocked() throws {
    let audioEngine = AVAudioEngine()
    let player = AVAudioPlayerNode()

    let inputNode = audioEngine.inputNode
    // Enable Apple hardware acoustic echo cancellation (Voice Processing I/O)
    do {
      try inputNode.setVoiceProcessingEnabled(true)
    } catch {
      NSLog("[LinguaAudio] Voice processing unavailable: \(error.localizedDescription)")
    }

    audioEngine.attach(player)
    audioEngine.connect(player, to: audioEngine.mainMixerNode, format: self.playbackFormat)

    let inputFormat = inputNode.outputFormat(forBus: 0)
    guard let audioConverter = AVAudioConverter(from: inputFormat, to: self.captureFormat) else {
      throw NSError(
        domain: "LinguaAudio",
        code: -1,
        userInfo: [NSLocalizedDescriptionKey: "Failed to create 16kHz PCM audio converter"]
      )
    }

    self.converter = audioConverter
    self.engine = audioEngine
    self.playerNode = player

    inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
      guard let self = self, self.isRunning, !self.isMuted else { return }
      self.processCapturedBuffer(buffer)
    }

    audioEngine.prepare()
    try audioEngine.start()
    player.play()
    self.isRunning = true
  }

  private func processCapturedBuffer(_ inputBuffer: AVAudioPCMBuffer) {
    guard let converter = self.converter else { return }

    let ratio = self.captureFormat.sampleRate / inputBuffer.format.sampleRate
    let outCapacity = AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 16
    guard let outBuffer = AVAudioPCMBuffer(
      pcmFormat: self.captureFormat,
      frameCapacity: outCapacity
    ) else {
      return
    }

    var inputConsumed = false
    var convertError: NSError?
    let status = converter.convert(to: outBuffer, error: &convertError) { _, outStatus in
      if inputConsumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      inputConsumed = true
      outStatus.pointee = .haveData
      return inputBuffer
    }

    guard status != .error, convertError == nil, outBuffer.frameLength > 0 else {
      return
    }

    guard let int16Ptr = outBuffer.int16ChannelData?[0] else { return }
    let frameCount = Int(outBuffer.frameLength)

    var sumSq: Double = 0
    for i in 0..<frameCount {
      let normalized = Double(int16Ptr[i]) / 32768.0
      sumSq += normalized * normalized
    }
    let rms = sqrt(sumSq / Double(max(1, frameCount)))

    let byteCount = frameCount * MemoryLayout<Int16>.size
    let data = Data(bytes: int16Ptr, count: byteCount)
    self.onMicAudio(data.base64EncodedString(), rms)
  }

  private func stopLocked() {
    self.isRunning = false

    if let engine = self.engine {
      engine.inputNode.removeTap(onBus: 0)
      self.playerNode?.stop()
      engine.stop()
    }
    self.engine = nil
    self.playerNode = nil
    self.converter = nil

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
      if let engine = self.engine, !engine.isRunning {
        try? engine.start()
        self.playerNode?.play()
      }
    }
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    // Call ended or interrupted by system
  }
}
