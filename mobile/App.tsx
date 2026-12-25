import React, { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DialerScreen } from './src/components/DialerScreen';
import { InCallScreen } from './src/components/InCallScreen';
import { SettingsModal } from './src/components/SettingsModal';
import { fetchServerConfig } from './src/services/api';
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
  type ServerCapabilities,
  type TranscriptItem,
} from './src/types';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(
    null,
  );
  const [mode, setMode] = useState<CallMode>('phone');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [settingsVisible, setSettingsVisible] = useState(false);

  // Active call state
  const [inCall, setInCall] = useState(false);
  const [starting, setStarting] = useState(false);
  const [callState, setCallState] = useState<CallState>('idle');
  const [statusDetail, setStatusDetail] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [transcripts, setTranscripts] = useState<TranscriptItem[]>([]);
  const [micLevel, setMicLevel] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaker, setIsSpeaker] = useState(false);

  const managerRef = useRef<MobileCallManager | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
    setMicLevel(0);
    setIsMuted(false);
    setIsSpeaker(mode === 'demo');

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
      onMicLevel: (rms) => setMicLevel(rms),
      onMuteSync: (muted) => setIsMuted(muted),
      onEnded: (reason) => {
        stopTimer();
        setInCall(false);
        setStarting(false);
        setCallState('idle');
        setStatusDetail('');
        if (reason) {
          Alert.alert('通话结束', reason);
        }
      },
    });
    managerRef.current = manager;

    try {
      setTargetLabel(
        mode === 'phone'
          ? phoneNumber.trim()
          : `本地自测 (${settings.myLanguage} → ${settings.remoteLanguage})`,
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

      if (mode === 'demo') {
        await manager.setSpeaker(true);
      }
    } catch (err) {
      stopTimer();
      setInCall(false);
      Alert.alert(
        '无法发起通话',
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
    await managerRef.current?.hangup('你挂断了通话');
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
            targetLabel={targetLabel}
            callState={callState}
            statusDetail={statusDetail}
            elapsedSeconds={elapsedSeconds}
            transcripts={transcripts}
            micLevel={micLevel}
            isMuted={isMuted}
            isSpeaker={isSpeaker}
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
