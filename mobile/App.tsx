import React, { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  playAudioFileBase64,
  startClipRecording,
  stopAudioFilePlayback,
  stopClipRecording,
} from './modules/lingua-audio';
import { DialerScreen } from './src/components/DialerScreen';
import { InCallScreen } from './src/components/InCallScreen';
import { SettingsModal } from './src/components/SettingsModal';
import { copilotSpeakApi, fetchServerConfig } from './src/services/api';
import { MobileCallManager } from './src/services/callManager';
import {
  DEFAULT_SETTINGS,
  loadAppSettings,
  saveAppSettings,
} from './src/services/storage';
import {
  DEFAULT_LANGUAGES,
  type AppSettings,
  type CallMode,
  type CallState,
  type CopilotSuggestion,
  type ServerCapabilities,
  type TranscriptItem,
} from './src/types';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(
    null,
  );
  const [mode, setMode] = useState<CallMode>('copilot');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [settingsVisible, setSettingsVisible] = useState(false);

  // Active call / copilot state
  const [inCall, setInCall] = useState(false);
  const [starting, setStarting] = useState(false);
  const [callState, setCallState] = useState<CallState>('idle');
  const [statusDetail, setStatusDetail] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [transcripts, setTranscripts] = useState<TranscriptItem[]>([]);
  const [copilotSuggestion, setCopilotSuggestion] =
    useState<CopilotSuggestion | null>(null);
  const [speakStatus, setSpeakStatus] = useState('');
  const [isPttRecording, setIsPttRecording] = useState(false);
  const [isSpeakingOut, setIsSpeakingOut] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaker, setIsSpeaker] = useState(true);

  const managerRef = useRef<MobileCallManager | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speakSeqRef = useRef(0);

  useEffect(() => {
    void (async () => {
      const saved = await loadAppSettings();
      setSettings(saved);
      if (saved.serverUrl) {
        try {
          const caps = await fetchServerConfig(saved.serverUrl);
          setCapabilities(caps);
        } catch {
          // wait for user to update settings
        }
      }
    })();
  }, []);

  const stopTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    stopTimer();
    setElapsedSeconds(0);
    timerRef.current = setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
  };

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveAppSettings(next);
      return next;
    });
  };

  const executeSpeakForMe = async (payload: {
    text?: string;
    originalText?: string;
    alreadyTranslated?: boolean;
    audioBase64?: string;
    mimeType?: string;
  }) => {
    if (isSpeakingOut) return;
    setIsSpeakingOut(true);
    managerRef.current?.setListenPaused(true);
    setSpeakStatus('🧬 正在翻译并用你的声音合成外放...');

    try {
      const result = await copilotSpeakApi({
        baseUrl: settings.serverUrl,
        accessToken: settings.accessToken,
        ...payload,
        sourceLanguage: settings.myLanguage,
        targetLanguage: settings.remoteLanguage,
        voiceId: settings.clonedVoiceId || undefined,
      });

      const bubbleId = `spoken-${++speakSeqRef.current}`;
      setTranscripts((prev) => [
        ...prev,
        {
          id: bubbleId,
          direction: 'outbound',
          role: 'translated',
          text: result.translatedText,
          subText:
            result.originalText && result.originalText !== result.translatedText
              ? result.originalText
              : undefined,
          tagOverride: result.usedClonedVoice
            ? `🧬 替我说（我的克隆音色 · ${result.engine}）`
            : `🔊 替我说（默认音色 · ${result.engine}）`,
          warningText: result.fallbackReason
            ? `⚠️ ${result.fallbackReason}`
            : undefined,
          isFinal: true,
          timestamp: Date.now(),
        },
      ]);

      managerRef.current?.notifyCopilotSpoken(
        result.originalText,
        result.translatedText,
      );

      setSpeakStatus(
        result.usedClonedVoice
          ? '🔊 正在用你的克隆声音大声回复对方...'
          : '🔊 正在外放英文回复...',
      );

      if (result.audioBase64 && result.mimeType) {
        await playAudioFileBase64(result.audioBase64, result.mimeType);
      }
    } catch (err) {
      Alert.alert('替我说失败', err instanceof Error ? err.message : String(err));
    } finally {
      setTimeout(() => {
        setIsSpeakingOut(false);
        setSpeakStatus('');
        managerRef.current?.setListenPaused(false);
      }, 450);
    }
  };

  const handleStartPtt = async () => {
    if (isPttRecording || isSpeakingOut) return;
    try {
      managerRef.current?.setListenPaused(true);
      await startClipRecording(false);
      setIsPttRecording(true);
    } catch (err) {
      managerRef.current?.setListenPaused(false);
      Alert.alert(
        '录音启动失败',
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  const handleStopPtt = async () => {
    if (!isPttRecording) return;
    setIsPttRecording(false);
    try {
      const clip = await stopClipRecording();
      if (!clip.audioBase64 || clip.audioBase64.length < 400) {
        managerRef.current?.setListenPaused(false);
        return;
      }
      await executeSpeakForMe({
        audioBase64: clip.audioBase64,
        mimeType: clip.mimeType,
      });
    } catch (err) {
      managerRef.current?.setListenPaused(false);
      Alert.alert('录音处理失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartCall = async () => {
    if (!settings.serverUrl.trim()) {
      Alert.alert('未配置后端服务器', '请先点击右上角「设置」填写你的后端 HTTPS 地址。', [
        { text: '去设置', onPress: () => setSettingsVisible(true) },
      ]);
      return;
    }

    if (mode === 'phone' && !phoneNumber.trim()) {
      Alert.alert('请输入号码', '请输入带国际区号的 E.164 号码（例如 +14155552671）。');
      return;
    }

    setStarting(true);
    setTranscripts([]);
    setCopilotSuggestion(null);
    setSpeakStatus('');
    setIsPttRecording(false);
    setIsSpeakingOut(false);
    setMicLevel(0);
    setIsMuted(false);
    setIsSpeaker(mode !== 'phone');

    const manager = new MobileCallManager({
      onStateChange: (nextState, detail) => {
        setCallState(nextState);
        setStatusDetail(detail);
      },
      onTranscript: (item) => {
        setTranscripts((prev) => {
          const idx = prev.findIndex((x) => x.id === item.id);
          if (idx === -1) return [...prev, item];
          const copy = [...prev];
          copy[idx] = item;
          return copy;
        });
      },
      onCopilotSuggestions: (suggestion) => {
        setCopilotSuggestion(suggestion);
      },
      onMicLevel: (rms) => setMicLevel(rms),
      onMuteSync: (muted) => setIsMuted(muted),
      onEnded: (reason) => {
        stopTimer();
        stopAudioFilePlayback();
        setInCall(false);
        setStarting(false);
        setCallState('idle');
        setStatusDetail('');
        setIsPttRecording(false);
        setIsSpeakingOut(false);
        if (reason) {
          Alert.alert('会话结束', reason);
        }
      },
    });
    managerRef.current = manager;

    try {
      setTargetLabel(
        mode === 'phone'
          ? phoneNumber.trim()
          : mode === 'copilot'
            ? `🎧 旁听助手 (${settings.remoteLanguage} → ${settings.myLanguage})`
            : `🎙️ 本地自测 (${settings.myLanguage} → ${settings.remoteLanguage})`,
      );
      setInCall(true);
      startTimer();

      await manager.start({
        serverUrl: settings.serverUrl,
        accessToken: settings.accessToken,
        mode,
        provider: settings.provider,
        myLanguage: settings.myLanguage,
        remoteLanguage: settings.remoteLanguage,
        toPhoneNumber: mode === 'phone' ? phoneNumber.trim() : undefined,
        fromCallerId: settings.fromCallerId || undefined,
      });
    } catch (err) {
      stopTimer();
      setInCall(false);
      Alert.alert(
        '无法启动会话',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setStarting(false);
    }
  };

  const handleToggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    managerRef.current?.setMuted(next);
  };

  const handleToggleSpeaker = async () => {
    const next = !isSpeaker;
    setIsSpeaker(next);
    await managerRef.current?.setSpeaker(next);
  };

  const handleHangup = async () => {
    stopAudioFilePlayback();
    await managerRef.current?.hangup('你结束了会话');
  };

  const languages = capabilities?.languages?.length
    ? capabilities.languages
    : DEFAULT_LANGUAGES;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="light" />
        {inCall ? (
          <InCallScreen
            mode={mode}
            targetLabel={targetLabel}
            callState={callState}
            statusDetail={statusDetail}
            elapsedSeconds={elapsedSeconds}
            transcripts={transcripts}
            copilotSuggestion={copilotSuggestion}
            speakStatus={speakStatus}
            isPttRecording={isPttRecording}
            isSpeakingOut={isSpeakingOut}
            micLevel={micLevel}
            isMuted={isMuted}
            isSpeaker={isSpeaker}
            onPressReplyChip={(reply) =>
              void executeSpeakForMe({
                text: reply.targetText,
                originalText: reply.zh,
                alreadyTranslated: true,
              })
            }
            onStartPtt={() => void handleStartPtt()}
            onStopPtt={() => void handleStopPtt()}
            onSubmitTypedSpeak={(text) =>
              void executeSpeakForMe({ text, alreadyTranslated: false })
            }
            onToggleMute={handleToggleMute}
            onToggleSpeaker={() => void handleToggleSpeaker()}
            onHangup={() => void handleHangup()}
          />
        ) : (
          <DialerScreen
            settings={settings}
            languages={languages}
            capabilities={capabilities}
            mode={mode}
            phoneNumber={phoneNumber}
            starting={starting}
            onModeChange={setMode}
            onPhoneChange={setPhoneNumber}
            onUpdateSettings={updateSettings}
            onOpenSettings={() => setSettingsVisible(true)}
            onStartCall={() => void handleStartCall()}
          />
        )}

        <SettingsModal
          visible={settingsVisible}
          settings={settings}
          onClose={() => setSettingsVisible(false)}
          onSave={(next, caps) => {
            setSettings(next);
            void saveAppSettings(next);
            if (caps) setCapabilities(caps);
          }}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#070b16',
  },
});
