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

    // High-fidelity clip recording (for 20s voice cloning or push-to-talk)
    AsyncFunction("startClipRecording") { (studioRaw: Bool) in
      try self.callEngine.startClipRecording(studioRaw: studioRaw)
    }

    AsyncFunction("stopClipRecording") { () -> [String: String] in
      return try self.callEngine.stopClipRecording()
    }

    // Native MP3/WAV playback for "Speak For Me" cloned voice output
    AsyncFunction("playAudioFileBase64") { (audioBase64: String, mimeType: String, promise: Promise) in
      self.callEngine.playAudioFileBase64(audioBase64, mimeType: mimeType, promise: promise)
    }

    Function("stopAudioFilePlayback") {
      self.callEngine.stopAudioFilePlayback()
    }
  }
}

private final class LinguaCallAudioEngine: NSObject, CXProviderDelegate, AVAudioPlayerDelegate {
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

  // Clip recording (voice clone sample / push-to-talk) & file playback (cloned voice MP3/WAV)
  private var clipRecorder: AVAudioRecorder?
  private var clipFileURL: URL?
  private var isRecordingPttFromEngine = false
  private var pttCapturedSamples: [Int16] = []
  private var filePlayer: AVAudioPlayer?
  private var filePlayerURL: URL?
  private var filePlaybackPromise: Promise?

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

  // MARK: - High-Fidelity Clip Recording (Voice Clone Sample & Push-to-Talk)

  func startClipRecording(studioRaw: Bool) throws {
    try ensureMicrophonePermission()

    try audioQueue.sync {
      // If AVAudioEngine is already running (e.g. push-to-talk during Copilot listening),
      // capture directly from the live engine tap to avoid dual-recorder audio session conflict.
      if self.isRunning && !studioRaw {
        self.captureLock.lock()
        self.pttCapturedSamples.removeAll(keepingCapacity: true)
        self.isRecordingPttFromEngine = true
        self.captureLock.unlock()
        return
      }

      self.clipRecorder?.stop()
      self.clipRecorder = nil
      if let oldUrl = self.clipFileURL {
        try? FileManager.default.removeItem(at: oldUrl)
        self.clipFileURL = nil
      }

      if !self.isRunning {
        let session = AVAudioSession.sharedInstance()
        let mode: AVAudioSession.Mode = studioRaw ? .measurement : .default
        try session.setCategory(
          .playAndRecord,
          mode: mode,
          options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
        )
        try session.setActive(true)
      }

      let fileURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("linguacall_clip_\(UUID().uuidString).m4a")
      let settings: [String: Any] = [
        AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
        AVSampleRateKey: 44100.0,
        AVNumberOfChannelsKey: 1,
        AVEncoderBitRateKey: 128000,
        AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
      ]

      let recorder = try AVAudioRecorder(url: fileURL, settings: settings)
      recorder.prepareToRecord()
      guard recorder.record() else {
        throw NSError(
          domain: "LinguaAudio",
          code: -3,
          userInfo: [NSLocalizedDescriptionKey: "无法启动麦克风录音"]
        )
      }
      self.clipRecorder = recorder
      self.clipFileURL = fileURL
    }
  }

  private func buildWavData(samples: [Int16], sampleRate: UInt32) -> Data {
    let dataSize = UInt32(samples.count * MemoryLayout<Int16>.size)
    let riffSize = 36 + dataSize
    let byteRate = sampleRate * 2
    var header = Data(capacity: 44 + Int(dataSize))

    func appendU32(_ val: UInt32) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { header.append(contentsOf: $0) }
    }
    func appendU16(_ val: UInt16) {
      var le = val.littleEndian
      withUnsafeBytes(of: &le) { header.append(contentsOf: $0) }
    }

    header.append(contentsOf: "RIFF".utf8)
    appendU32(riffSize)
    header.append(contentsOf: "WAVE".utf8)
    header.append(contentsOf: "fmt ".utf8)
    appendU32(16)
    appendU16(1) // PCM
    appendU16(1) // mono
    appendU32(sampleRate)
    appendU32(byteRate)
    appendU16(2) // blockAlign
    appendU16(16) // bitsPerSample
    header.append(contentsOf: "data".utf8)
    appendU32(dataSize)

    samples.withUnsafeBytes { rawPtr in
      if let base = rawPtr.baseAddress {
        header.append(contentsOf: UnsafeRawBufferPointer(start: base, count: rawPtr.count))
      }
    }
    return header
  }

  func stopClipRecording() throws -> [String: String] {
    return try audioQueue.sync {
      self.captureLock.lock()
      let wasEnginePtt = self.isRecordingPttFromEngine
      let captured = wasEnginePtt ? self.pttCapturedSamples : []
      self.isRecordingPttFromEngine = false
      self.pttCapturedSamples.removeAll(keepingCapacity: false)
      self.captureLock.unlock()

      if wasEnginePtt {
        let wavData = self.buildWavData(samples: captured, sampleRate: 16000)
        return [
          "audioBase64": wavData.base64EncodedString(),
          "mimeType": "audio/wav"
        ]
      }

      guard let recorder = self.clipRecorder, let fileURL = self.clipFileURL else {
        throw NSError(
          domain: "LinguaAudio",
          code: -4,
          userInfo: [NSLocalizedDescriptionKey: "当前没有进行中的录音"]
        )
      }
      recorder.stop()
      self.clipRecorder = nil
      self.clipFileURL = nil

      let data = try Data(contentsOf: fileURL)
      try? FileManager.default.removeItem(at: fileURL)

      if !self.isRunning {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      }

      return [
        "audioBase64": data.base64EncodedString(),
        "mimeType": "audio/mp4"
      ]
    }
  }

  // MARK: - Native MP3/WAV File Playback ("Speak For Me")

  func playAudioFileBase64(_ audioBase64: String, mimeType: String, promise: Promise) {
    guard let data = Data(base64Encoded: audioBase64), !data.isEmpty else {
      promise.resolve(nil)
      return
    }

    audioQueue.async {
      self.stopAudioFilePlaybackLocked()

      let ext = mimeType.lowercased().contains("wav") ? "wav" : "mp3"
      let fileURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("linguacall_speak_\(UUID().uuidString).\(ext)")

      do {
        try data.write(to: fileURL)
        let session = AVAudioSession.sharedInstance()
        if !self.isRunning {
          try session.setCategory(
            .playAndRecord,
            mode: .default,
            options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
          )
          try session.setActive(true)
        }
        try? session.overrideOutputAudioPort(.speaker)

        let player = try AVAudioPlayer(contentsOf: fileURL)
        player.delegate = self
        player.volume = 1.0
        player.prepareToPlay()
        self.filePlayer = player
        self.filePlayerURL = fileURL
        self.filePlaybackPromise = promise

        if !player.play() {
          self.finishFilePlaybackLocked()
        }
      } catch {
        try? FileManager.default.removeItem(at: fileURL)
        promise.reject("PLAYBACK_ERROR", error.localizedDescription)
      }
    }
  }

  func stopAudioFilePlayback() {
    audioQueue.async {
      self.stopAudioFilePlaybackLocked()
    }
  }

  private func stopAudioFilePlaybackLocked() {
    if let player = self.filePlayer {
      player.stop()
      self.filePlayer = nil
    }
    if let url = self.filePlayerURL {
      try? FileManager.default.removeItem(at: url)
      self.filePlayerURL = nil
    }
    if let promise = self.filePlaybackPromise {
      self.filePlaybackPromise = nil
      promise.resolve(nil)
    }
  }

  private func finishFilePlaybackLocked() {
    self.filePlayer = nil
    if let url = self.filePlayerURL {
      try? FileManager.default.removeItem(at: url)
      self.filePlayerURL = nil
    }
    if let promise = self.filePlaybackPromise {
      self.filePlaybackPromise = nil
      promise.resolve(nil)
    }
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    audioQueue.async {
      self.finishFilePlaybackLocked()
    }
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    audioQueue.async {
      self.finishFilePlaybackLocked()
    }
  }

  // MARK: - Realtime PCM24k Playback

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
    _ = audioEngine.outputNode

    let inputNode = audioEngine.inputNode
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
      if self.isRecordingPttFromEngine {
        self.pttCapturedSamples.append(int16Sample)
      } else {
        self.pendingSamples.append(int16Sample)
      }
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
    self.isRecordingPttFromEngine = false
    self.pttCapturedSamples.removeAll(keepingCapacity: false)
    self.pendingSamples.removeAll(keepingCapacity: false)
    self.captureLock.unlock()

    self.stopAudioFilePlaybackLocked()
    self.clipRecorder?.stop()
    self.clipRecorder = nil
    if let url = self.clipFileURL {
      try? FileManager.default.removeItem(at: url)
      self.clipFileURL = nil
    }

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
