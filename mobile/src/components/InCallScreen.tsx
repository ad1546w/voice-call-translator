import React, { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import type {
  CallMode,
  CallState,
  CopilotSuggestion,
  TranscriptItem,
} from '../types';

interface InCallScreenProps {
  mode: CallMode;
  targetLabel: string;
  callState: CallState;
  statusDetail: string;
  elapsedSeconds: number;
  transcripts: TranscriptItem[];
  copilotSuggestion: CopilotSuggestion | null;
  speakStatus: string;
  isPttRecording: boolean;
  isSpeakingOut: boolean;
  micLevel: number;
  isMuted: boolean;
  isSpeaker: boolean;
  onPressReplyChip: (reply: { zh: string; targetText: string }) => void;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onSubmitTypedSpeak: (text: string) => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onHangup: () => void;
}

function formatTimer(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function InCallScreen({
  mode,
  targetLabel,
  callState,
  statusDetail,
  elapsedSeconds,
  transcripts,
  copilotSuggestion,
  speakStatus,
  isPttRecording,
  isSpeakingOut,
  micLevel,
  isMuted,
  isSpeaker,
  onPressReplyChip,
  onStartPtt,
  onStopPtt,
  onSubmitTypedSpeak,
  onToggleMute,
  onToggleSpeaker,
  onHangup,
}: InCallScreenProps) {
  const listRef = useRef<FlatList<TranscriptItem>>(null);
  const [typedText, setTypedText] = useState('');
  const isCopilot = mode === 'copilot';

  useEffect(() => {
    if (transcripts.length > 0) {
      listRef.current?.scrollToEnd({ animated: true });
    }
  }, [transcripts]);

  const meterPct = Math.min(100, Math.round(micLevel * 420));

  const handleSendTyped = () => {
    const clean = typedText.trim();
    if (!clean) return;
    setTypedText('');
    onSubmitTypedSpeak(clean);
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Call Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.targetText} numberOfLines={1}>
            {targetLabel}
          </Text>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.dot,
                callState === 'connected' ? styles.dotGreen : styles.dotAmber,
              ]}
            />
            <Text style={styles.statusText} numberOfLines={2}>
              {statusDetail || callState}
            </Text>
          </View>
        </View>
        <Text style={styles.timer}>{formatTimer(elapsedSeconds)}</Text>
      </View>

      {/* Bilingual Live Transcript */}
      <View style={styles.feedCard}>
        <FlatList
          ref={listRef}
          data={transcripts}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.feedContent}
          ListEmptyComponent={
            <Text style={styles.emptyHint}>
              {isCopilot
                ? '把主手机开免提放旁边，对方说的话将实时翻译成中文并生成推荐回复...'
                : '接通后，你和对方的实时双语字幕将在此滚动显示...'}
            </Text>
          }
          renderItem={({ item }) => {
            const isOut = item.direction === 'outbound';
            return (
              <View
                style={[
                  styles.bubble,
                  isOut ? styles.bubbleOut : styles.bubbleIn,
                ]}
              >
                <Text style={styles.bubbleTag}>
                  {item.tagOverride
                    ? item.tagOverride
                    : isOut
                      ? item.role === 'original'
                        ? '我（原声）'
                        : '译文 → 对方听见'
                      : item.role === 'original'
                        ? '对方（原声）'
                        : '实时中文翻译'}
                </Text>
                <Text
                  style={
                    item.role === 'translated'
                      ? styles.bubbleMain
                      : styles.bubbleSub
                  }
                >
                  {item.text}
                </Text>
                {item.subText ? (
                  <Text style={styles.bubbleSubExtra}>{item.subText}</Text>
                ) : null}
                {item.warningText ? (
                  <Text style={styles.bubbleWarn}>{item.warningText}</Text>
                ) : null}
              </View>
            );
          }}
        />
      </View>

      {/* Copilot AI Suggestions + Push-To-Talk / Type Speak For Me */}
      {isCopilot ? (
        <View style={styles.copilotBar}>
          {copilotSuggestion &&
          (copilotSuggestion.intentSummary || copilotSuggestion.warning) ? (
            <View style={styles.insightBox}>
              {copilotSuggestion.intentSummary ? (
                <Text style={styles.insightSummary}>
                  💡 对方意图：{copilotSuggestion.intentSummary}
                </Text>
              ) : null}
              {copilotSuggestion.warning ? (
                <Text style={styles.insightWarning}>
                  ⚠️ 提醒：{copilotSuggestion.warning}
                </Text>
              ) : null}
            </View>
          ) : null}

          {copilotSuggestion?.replies?.length ? (
            <View style={styles.replyList}>
              {copilotSuggestion.replies.map((r, idx) => (
                <Pressable
                  key={idx}
                  style={styles.replyChip}
                  disabled={isSpeakingOut}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    onPressReplyChip(r);
                  }}
                >
                  <Text style={styles.replyZh}>🔊 {r.zh}</Text>
                  <Text style={styles.replyEn} numberOfLines={2}>
                    {r.targetText}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {speakStatus ? (
            <Text style={styles.speakStatus}>{speakStatus}</Text>
          ) : null}

          <Pressable
            style={[
              styles.pttBtn,
              isPttRecording && styles.pttBtnActive,
              isSpeakingOut && { opacity: 0.6 },
            ]}
            disabled={isSpeakingOut}
            onPressIn={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onStartPtt();
            }}
            onPressOut={onStopPtt}
          >
            <Text style={styles.pttBtnText}>
              {isPttRecording
                ? '🔴 正在听你说中文... 松手用你的声音外放'
                : '🎙️ 按住说中文 → 松手用你的声音替我说'}
            </Text>
          </Pressable>

          <View style={styles.typeRow}>
            <TextInput
              style={styles.typeInput}
              value={typedText}
              onChangeText={setTypedText}
              placeholder="或打字输入中文替我说..."
              placeholderTextColor="#64748b"
              returnKeyType="send"
              onSubmitEditing={handleSendTyped}
            />
            <Pressable
              style={styles.sendBtn}
              disabled={isSpeakingOut}
              onPress={handleSendTyped}
            >
              <Text style={styles.sendBtnText}>替我说</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Mic Meter */}
      <View style={styles.meterRow}>
        <Text style={styles.meterLabel}>麦克风输入</Text>
        <View style={styles.meterTrack}>
          <View style={[styles.meterFill, { width: `${meterPct}%` }]} />
        </View>
      </View>

      {/* Controls */}
      <View style={styles.controlsRow}>
        <Pressable
          style={[styles.ctrlBtn, isMuted && styles.ctrlBtnActive]}
          onPress={onToggleMute}
        >
          <Text style={styles.ctrlIcon}>{isMuted ? '🔇' : '🎤'}</Text>
          <Text style={styles.ctrlLabel}>
            {isCopilot
              ? isMuted
                ? '已暂停'
                : '暂停监听'
              : isMuted
                ? '已静音'
                : '静音'}
          </Text>
        </Pressable>

        {!isCopilot ? (
          <Pressable
            style={[styles.ctrlBtn, isSpeaker && styles.ctrlBtnActive]}
            onPress={onToggleSpeaker}
          >
            <Text style={styles.ctrlIcon}>{isSpeaker ? '🔊' : '🔈'}</Text>
            <Text style={styles.ctrlLabel}>{isSpeaker ? '免提' : '听筒'}</Text>
          </Pressable>
        ) : null}

        <Pressable style={[styles.ctrlBtn, styles.hangupBtn]} onPress={onHangup}>
          <Text style={styles.ctrlIcon}>📵</Text>
          <Text style={[styles.ctrlLabel, { color: '#ffffff' }]}>
            {isCopilot ? '结束' : '挂断'}
          </Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 14, gap: 10 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#11182d',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    gap: 10,
  },
  targetText: { color: '#ffffff', fontSize: 18, fontWeight: '700' },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotGreen: { backgroundColor: '#22c55e' },
  dotAmber: { backgroundColor: '#f59e0b' },
  statusText: { color: '#94a3b8', fontSize: 11.5, flexShrink: 1 },
  timer: {
    color: '#38bdf8',
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  feedCard: {
    flex: 1,
    backgroundColor: '#11182d',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    overflow: 'hidden',
  },
  feedContent: { padding: 12, gap: 8, flexGrow: 1 },
  emptyHint: {
    color: '#64748b',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 50,
    lineHeight: 20,
  },
  bubble: {
    maxWidth: '90%',
    padding: 10,
    borderRadius: 15,
  },
  bubbleOut: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(124, 58, 237, 0.3)',
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.45)',
  },
  bubbleIn: {
    alignSelf: 'flex-start',
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
  },
  bubbleTag: { color: '#94a3b8', fontSize: 10, marginBottom: 3 },
  bubbleMain: { color: '#ffffff', fontSize: 14.5, lineHeight: 20 },
  bubbleSub: { color: '#cbd5e1', fontSize: 12.5, lineHeight: 18 },
  bubbleSubExtra: { color: '#cbd5e1', fontSize: 12, marginTop: 3 },
  bubbleWarn: { color: '#fca5a5', fontSize: 11.5, marginTop: 4 },
  copilotBar: { gap: 7 },
  insightBox: {
    backgroundColor: '#0c162c',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
    borderRadius: 12,
    padding: 9,
    gap: 3,
  },
  insightSummary: { color: '#bae6fd', fontSize: 12, fontWeight: '600' },
  insightWarning: { color: '#fca5a5', fontSize: 11.5, fontWeight: '600' },
  replyList: { gap: 6 },
  replyChip: {
    backgroundColor: '#1e1b4b',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.45)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  replyZh: { color: '#e9d5ff', fontSize: 12.5, fontWeight: '700' },
  replyEn: { color: '#cbd5e1', fontSize: 11.5, marginTop: 2 },
  speakStatus: { color: '#fde68a', fontSize: 12, textAlign: 'center' },
  pttBtn: {
    height: 48,
    borderRadius: 14,
    backgroundColor: '#7c3aed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pttBtnActive: { backgroundColor: '#dc2626' },
  pttBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  typeRow: { flexDirection: 'row', gap: 8 },
  typeInput: {
    flex: 1,
    backgroundColor: '#11182d',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    color: '#ffffff',
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
  },
  sendBtn: {
    backgroundColor: '#0284c7',
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  sendBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meterLabel: { color: '#94a3b8', fontSize: 11.5 },
  meterTrack: {
    flex: 1,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    overflow: 'hidden',
  },
  meterFill: { height: '100%', backgroundColor: '#22c55e', borderRadius: 999 },
  controlsRow: { flexDirection: 'row', gap: 10, paddingBottom: 4 },
  ctrlBtn: {
    flex: 1,
    height: 54,
    borderRadius: 16,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.2)',
  },
  ctrlBtnActive: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: '#f59e0b',
  },
  hangupBtn: { backgroundColor: '#dc2626', borderColor: '#ef4444' },
  ctrlIcon: { fontSize: 18 },
  ctrlLabel: { color: '#e2e8f0', fontSize: 13, fontWeight: '600' },
});
