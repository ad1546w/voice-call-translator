import React, { useEffect, useRef } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { CallState, TranscriptItem } from '../types';

interface InCallScreenProps {
  targetLabel: string;
  callState: CallState;
  statusDetail: string;
  elapsedSeconds: number;
  transcripts: TranscriptItem[];
  micLevel: number;
  isMuted: boolean;
  isSpeaker: boolean;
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
  targetLabel,
  callState,
  statusDetail,
  elapsedSeconds,
  transcripts,
  micLevel,
  isMuted,
  isSpeaker,
  onToggleMute,
  onToggleSpeaker,
  onHangup,
}: InCallScreenProps) {
  const listRef = useRef<FlatList<TranscriptItem>>(null);

  useEffect(() => {
    if (transcripts.length > 0) {
      listRef.current?.scrollToEnd({ animated: true });
    }
  }, [transcripts]);

  const meterPct = Math.min(100, Math.round(micLevel * 420));

  return (
    <View style={styles.container}>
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
              接通后，你和对方的实时双语字幕将在此滚动显示...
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
                  {isOut
                    ? item.role === 'original'
                      ? '我（原声）'
                      : '译文 → 对方听见'
                    : item.role === 'original'
                      ? '对方（原声）'
                      : '译文 → 我听见'}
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
              </View>
            );
          }}
        />
      </View>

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
          <Text style={styles.ctrlLabel}>{isMuted ? '已静音' : '静音'}</Text>
        </Pressable>

        <Pressable
          style={[styles.ctrlBtn, isSpeaker && styles.ctrlBtnActive]}
          onPress={onToggleSpeaker}
        >
          <Text style={styles.ctrlIcon}>{isSpeaker ? '🔊' : '🔈'}</Text>
          <Text style={styles.ctrlLabel}>{isSpeaker ? '免提' : '听筒'}</Text>
        </Pressable>

        <Pressable style={[styles.ctrlBtn, styles.hangupBtn]} onPress={onHangup}>
          <Text style={styles.ctrlIcon}>📵</Text>
          <Text style={[styles.ctrlLabel, { color: '#ffffff' }]}>挂断</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#11182d',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    gap: 10,
  },
  targetText: { color: '#ffffff', fontSize: 20, fontWeight: '700' },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotGreen: { backgroundColor: '#22c55e' },
  dotAmber: { backgroundColor: '#f59e0b' },
  statusText: { color: '#94a3b8', fontSize: 12, flexShrink: 1 },
  timer: {
    color: '#38bdf8',
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  feedCard: {
    flex: 1,
    backgroundColor: '#11182d',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    overflow: 'hidden',
  },
  feedContent: { padding: 14, gap: 10, flexGrow: 1 },
  emptyHint: {
    color: '#64748b',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 80,
  },
  bubble: {
    maxWidth: '88%',
    padding: 11,
    borderRadius: 16,
  },
  bubbleOut: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(37, 99, 235, 0.3)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  bubbleIn: {
    alignSelf: 'flex-start',
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
  },
  bubbleTag: { color: '#94a3b8', fontSize: 10, marginBottom: 4 },
  bubbleMain: { color: '#ffffff', fontSize: 15, lineHeight: 21 },
  bubbleSub: { color: '#cbd5e1', fontSize: 13, lineHeight: 18 },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meterLabel: { color: '#94a3b8', fontSize: 12 },
  meterTrack: {
    flex: 1,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    overflow: 'hidden',
  },
  meterFill: { height: '100%', backgroundColor: '#22c55e', borderRadius: 999 },
  controlsRow: { flexDirection: 'row', gap: 10, paddingBottom: 8 },
  ctrlBtn: {
    flex: 1,
    height: 68,
    borderRadius: 18,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.2)',
  },
  ctrlBtnActive: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: '#f59e0b',
  },
  hangupBtn: { backgroundColor: '#dc2626', borderColor: '#ef4444' },
  ctrlIcon: { fontSize: 20 },
  ctrlLabel: { color: '#e2e8f0', fontSize: 12, fontWeight: '600' },
});
