require 'json'

Pod::Spec.new do |s|
  s.name           = 'LinguaAudio'
  s.version        = '1.0.0'
  s.summary        = 'Native iOS AVAudioEngine + CallKit duplex audio bridge for LinguaCall'
  s.description    = 'Provides hardware echo cancellation, 16kHz PCM16 mic capture, 24kHz PCM16 playback, speaker routing, and CallKit background keepalive.'
  s.author         = 'LinguaCall'
  s.homepage       = 'https://github.com/linguacall/voice-call-translator'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'AVFoundation', 'CallKit'
  s.source_files   = '**/*.{h,m,mm,swift}'
end
