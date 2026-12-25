import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Contacts from 'expo-contacts';
import * as Haptics from 'expo-haptics';
import {
  startClipRecording,
  stopClipRecording,
} from '../../modules/lingua-audio';
import { cloneVoiceApi } from '../services/api';
import type {
  AppSettings,
  CallMode,
  LanguageOption,
  ServerCapabilities,
} from '../types';

const SAMPLE_SCRIPT_TEXT =
  '你好，我正在录制我的声音样本，用来在国际通话中替我说流利的英文。今天天气很不错，希望一切沟通顺畅愉快。';

interface DialerScreenProps {
  settings: AppSettings;
  languages: LanguageOption[];
  capabilities: ServerCapabilities | null;
  mode: CallMode;
  phoneNumber: string;
  starting: boolean;
  onModeChange: (mode: CallMode) => void;
  onPhoneChange: (value: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSettings: () => void;
  onStartCall: () => void;
}

const KEYPAD_ROWS = [
  [
    { k: '1', sub: '' },
    { k: '2', sub: 'ABC' },
    { k: '3', sub: 'DEF' },
  ],
  [
    { k: '4', sub: 'GHI' },
    { k: '5', sub: 'JKL' },
    { k: '6', sub: 'MNO' },
  ],
  [
    { k: '7', sub: 'PQRS' },
    { k: '8', sub: 'TUV' },
    { k: '9', sub: 'WXYZ' },
  ],
  [
    { k: '*', sub: '' },
    { k: '0', sub: '+' },
    { k: '#', sub: '' },
  ],
];

export function DialerScreen({
  settings,
  languages,
  capabilities,
  mode,
  phoneNumber,
  starting,
  onModeChange,
  onPhoneChange,
  onUpdateSettings,
  onOpenSettings,
  onStartCall,
}: DialerScreenProps) {
  const [langPickerTarget, setLangPickerTarget] = useState<'my' | 'remote' | null>(
    null,
  );
  const [contactsModalVisible, setContactsModalVisible] = useState(false);
  const [contactsList, setContactsList] = useState<
    Array<{ id: string; name: string; phone: string }>
  >([]);
  const [contactSearch, setContactSearch] = useState('');

  // Voice cloning state
  const [isRecordingClone, setIsRecordingClone] = useState(false);
  const [cloneSecondsLeft, setCloneSecondsLeft] = useState(20);
  const [isCloningUpload, setIsCloningUpload] = useState(false);
  const cloneTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (cloneTimerRef.current) clearInterval(cloneTimerRef.current);
    };
  }, []);

  const getLangLabel = (code: string) =>
    languages.find((l) => l.code === code)?.label || code;

  const handleKeyPress = (key: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (key === '0' && phoneNumber === '') {
      onPhoneChange('+');
    } else {
      onPhoneChange(phoneNumber + key);
    }
  };

  const handleLongPressZero = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onPhoneChange(phoneNumber + '+');
  };

  const finishCloneRecording = async () => {
    if (cloneTimerRef.current) {
      clearInterval(cloneTimerRef.current);
      cloneTimerRef.current = null;
    }
    setIsRecordingClone(false);
    setIsCloningUpload(true);

    try {
      const clip = await stopClipRecording();
      const result = await cloneVoiceApi({
        baseUrl: settings.serverUrl,
        accessToken: settings.accessToken,
        audioBase64: clip.audioBase64,
        mimeType: clip.mimeType,
        referenceText: SAMPLE_SCRIPT_TEXT,
      });
      onUpdateSettings({
        clonedVoiceId: result.voiceId,
        clonedVoiceName: result.name,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        '声音克隆成功',
        '你的专属克隆音色已保存！开始旁听后点击「替我说」就会用你自己的声音回复。',
      );
    } catch (err) {
      Alert.alert(
        '声音克隆失败',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setIsCloningUpload(false);
    }
  };

  const toggleCloneRecording = async () => {
    if (!settings.serverUrl.trim()) {
      Alert.alert('未配置后端服务器', '请先点右上角「设置」填写你的 Render 服务器地址。');
      return;
    }
    if (capabilities && !capabilities.voiceCloneReady) {
      Alert.alert(
        '尚未开启声纹克隆',
        '请先在云端环境变量中添加 FISH_AUDIO_API_KEY（免费无月租），保存重启后再录制。',
      );
      return;
    }

    if (isRecordingClone) {
      await finishCloneRecording();
      return;
    }

    try {
      await startClipRecording(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      setIsRecordingClone(true);
      setCloneSecondsLeft(20);

      let sec = 20;
      cloneTimerRef.current = setInterval(() => {
        sec -= 1;
        if (sec <= 0) {
          void finishCloneRecording();
        } else {
          setCloneSecondsLeft(sec);
        }
      }, 1000);
    } catch (err) {
      Alert.alert(
        '无法开始录音',
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  const openContactsPicker = async () => {
    const { status } = await Contacts.requestPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('需要通讯录权限', '请在 iPhone 设置中允许 LinguaCall 读取通讯录。');
      return;
    }

    const { data } = await Contacts.getContactsAsync({
      fields: [Contacts.Fields.PhoneNumbers],
    });

    const items: Array<{ id: string; name: string; phone: string }> = [];
    for (const c of data) {
      const firstNum = c.phoneNumbers?.[0]?.number;
      if (!firstNum) continue;
      const cleaned = firstNum.replace(/[\s\-()]/g, '');
      items.push({
        id: c.id || `${c.name}-${cleaned}`,
        name: c.name || cleaned,
        phone: cleaned,
      });
    }
    setContactsList(items);
    setContactSearch('');
    setContactsModalVisible(true);
  };

  const filteredContacts = contactSearch.trim()
    ? contactsList.filter(
        (c) =>
          c.name.toLowerCase().includes(contactSearch.trim().toLowerCase()) ||
          c.phone.includes(contactSearch.trim()),
      )
    : contactsList;

  const effectiveVoiceId =
    settings.clonedVoiceId || capabilities?.defaultClonedVoiceId || '';
  const voiceProviderLabel =
    capabilities?.voiceCloneProvider === 'fishaudio'
      ? 'Fish Audio'
      : capabilities?.voiceCloneProvider === 'elevenlabs'
        ? 'ElevenLabs'
        : 'AI 默认';

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* Top Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.brandTitle}>LinguaCall</Text>
          <Text style={styles.brandSub} numberOfLines={1}>
            {capabilities
              ? `已连接 · ${capabilities.voiceCloneReady ? `${voiceProviderLabel} 声纹就绪` : 'Vertex 语音就绪'}`
              : '请先在右上角配置云端服务器地址'}
          </Text>
        </View>
        <Pressable style={styles.settingsBtn} onPress={onOpenSettings}>
          <Text style={styles.settingsBtnText}>⚙️ 设置</Text>
        </Pressable>
      </View>

      {/* Mode Switch (3 Modes) */}
      <View style={styles.card}>
        <View style={styles.modeRow}>
          <Pressable
            style={[styles.modeBtn, mode === 'copilot' && styles.modeBtnActive]}
            onPress={() => onModeChange('copilot')}
          >
            <Text
              style={[
                styles.modeBtnText,
                mode === 'copilot' && styles.modeBtnTextActive,
              ]}
            >
              🎧 旁听+替我说
            </Text>
          </Pressable>
          <Pressable
            style={[styles.modeBtn, mode === 'demo' && styles.modeBtnActive]}
            onPress={() => onModeChange('demo')}
          >
            <Text
              style={[
                styles.modeBtnText,
                mode === 'demo' && styles.modeBtnTextActive,
              ]}
            >
              🎙️ 本地自测
            </Text>
          </Pressable>
          <Pressable
            style={[styles.modeBtn, mode === 'phone' && styles.modeBtnActive]}
            onPress={() => onModeChange('phone')}
          >
            <Text
              style={[
                styles.modeBtnText,
                mode === 'phone' && styles.modeBtnTextActive,
              ]}
            >
              📞 真实电话
            </Text>
          </Pressable>
        </View>

        {/* Language Pair */}
        <View style={styles.langRow}>
          <Pressable
            style={styles.langBox}
            onPress={() => setLangPickerTarget('my')}
          >
            <Text style={styles.langTag}>我说</Text>
            <Text style={styles.langVal} numberOfLines={1}>
              {getLangLabel(settings.myLanguage)}
            </Text>
          </Pressable>

          <Pressable
            style={styles.swapBtn}
            onPress={() =>
              onUpdateSettings({
                myLanguage: settings.remoteLanguage,
                remoteLanguage: settings.myLanguage,
              })
            }
          >
            <Text style={styles.swapText}>⇄</Text>
          </Pressable>

          <Pressable
            style={styles.langBox}
            onPress={() => setLangPickerTarget('remote')}
          >
            <Text style={styles.langTag}>对方说</Text>
            <Text style={styles.langVal} numberOfLines={1}>
              {getLangLabel(settings.remoteLanguage)}
            </Text>
          </Pressable>
        </View>

        {/* Provider Toggle */}
        <View style={styles.providerRow}>
          <Text style={styles.providerLabel}>AI 实时引擎</Text>
          <View style={styles.providerPills}>
            <Pressable
              style={[
                styles.pill,
                settings.provider === 'gemini' && styles.pillActive,
              ]}
              onPress={() => onUpdateSettings({ provider: 'gemini' })}
            >
              <Text style={styles.pillText}>Gemini / Vertex</Text>
            </Pressable>
            <Pressable
              style={[
                styles.pill,
                settings.provider === 'openai' && styles.pillActive,
              ]}
              onPress={() => onUpdateSettings({ provider: 'openai' })}
            >
              <Text style={styles.pillText}>OpenAI</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {/* Mode-specific Body */}
      {mode === 'copilot' ? (
        <View style={styles.card}>
          <Text style={styles.copilotTitle}>🎧 旁听翻译 + 克隆自己声音替我说</Text>
          <Text style={styles.copilotDesc}>
            用主手机开免提打正常电话，本设备放旁边实时出中文翻译和 AI 推荐回复，点按或说中文即可用你的真实声音外放英文回复。
          </Text>

          <View style={styles.cloneCard}>
            <View style={styles.cloneHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cloneTitle}>🧬 我的克隆音色（{voiceProviderLabel}）</Text>
                <Text
                  style={[
                    styles.cloneStatus,
                    effectiveVoiceId && capabilities?.voiceCloneReady
                      ? styles.cloneStatusReady
                      : null,
                  ]}
                >
                  {effectiveVoiceId && capabilities?.voiceCloneReady
                    ? `✅ 已绑定 (${settings.clonedVoiceName || effectiveVoiceId.slice(0, 8)})`
                    : capabilities?.voiceCloneReady
                      ? '未录制样本，点击下方录制 20 秒即可克隆'
                      : '当前使用默认声线（在 Render 配 FISH_AUDIO_API_KEY 即可克隆）'}
                </Text>
              </View>
              {settings.clonedVoiceId ? (
                <Pressable
                  style={styles.resetBtn}
                  onPress={() =>
                    onUpdateSettings({ clonedVoiceId: '', clonedVoiceName: '' })
                  }
                >
                  <Text style={styles.resetBtnText}>重置</Text>
                </Pressable>
              ) : null}
            </View>

            <Text style={styles.scriptBox}>
              朗读示例（约 20 秒）：「{SAMPLE_SCRIPT_TEXT}」
            </Text>

            <Pressable
              style={[
                styles.cloneBtn,
                isRecordingClone && styles.cloneBtnRecording,
                isCloningUpload && styles.callBtnDisabled,
              ]}
              disabled={isCloningUpload}
              onPress={() => void toggleCloneRecording()}
            >
              {isCloningUpload ? (
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                  <ActivityIndicator color="#fff" size="small" />
                  <Text style={styles.cloneBtnText}>正在提取声纹并克隆...</Text>
                </View>
              ) : (
                <Text style={styles.cloneBtnText}>
                  {isRecordingClone
                    ? `⏹️ 录制中 (${cloneSecondsLeft}s，点此提前完成)`
                    : effectiveVoiceId
                      ? '🎙️ 重新录制 20 秒克隆我的声音'
                      : '🎙️ 录制 20 秒克隆我的声音'}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      ) : mode === 'phone' ? (
        <View style={styles.card}>
          <View style={styles.phoneInputRow}>
            <Pressable style={styles.contactBtn} onPress={openContactsPicker}>
              <Text style={styles.contactBtnText}>👤</Text>
            </Pressable>
            <TextInput
              style={styles.phoneInput}
              value={phoneNumber}
              onChangeText={onPhoneChange}
              placeholder="+14155552671"
              placeholderTextColor="#64748b"
              keyboardType="phone-pad"
            />
            <Pressable
              style={styles.backspaceBtn}
              onPress={() => onPhoneChange(phoneNumber.slice(0, -1))}
            >
              <Text style={styles.backspaceText}>⌫</Text>
            </Pressable>
          </View>
          <Text style={styles.phoneHint}>
            输入 E.164 国际号码（长按 0 输入 +），或点左侧图标选 iPhone 通讯录
          </Text>

          <View style={styles.keypad}>
            {KEYPAD_ROWS.map((row, rIdx) => (
              <View key={rIdx} style={styles.keypadRow}>
                {row.map((item) => (
                  <Pressable
                    key={item.k}
                    style={({ pressed }) => [
                      styles.keyBtn,
                      pressed && styles.keyBtnPressed,
                    ]}
                    onPress={() => handleKeyPress(item.k)}
                    onLongPress={item.k === '0' ? handleLongPressZero : undefined}
                  >
                    <Text style={styles.keyDigit}>{item.k}</Text>
                    {item.sub ? (
                      <Text style={styles.keySub}>{item.sub}</Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ))}
          </View>
        </View>
      ) : (
        <View style={[styles.card, styles.demoBox]}>
          <Text style={styles.demoEmoji}>🎙️</Text>
          <Text style={styles.demoTitle}>原生音频自测模式</Text>
          <Text style={styles.demoDesc}>
            使用 iPhone 原生音频通道直接对着手机说话，实时听见翻译后的声音并查看双语字幕，无需消耗 Twilio 话费。
          </Text>
        </View>
      )}

      {/* Start Action Button */}
      <Pressable
        style={[styles.callBtn, starting && styles.callBtnDisabled]}
        disabled={starting}
        onPress={onStartCall}
      >
        <Text style={styles.callBtnText}>
          {starting
            ? '正在连接...'
            : mode === 'copilot'
              ? '🎧 开始旁听 + 替我说'
              : mode === 'phone'
                ? '📞 发起实时翻译通话'
                : '🎙️ 开始本地同传测试'}
        </Text>
      </Pressable>

      {/* Language Picker Modal */}
      <Modal
        visible={langPickerTarget !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setLangPickerTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>
              {langPickerTarget === 'my' ? '选择我方语言' : '选择对方语言'}
            </Text>
            <FlatList
              data={languages}
              keyExtractor={(item) => item.code}
              renderItem={({ item }) => (
                <Pressable
                  style={styles.modalRow}
                  onPress={() => {
                    if (langPickerTarget === 'my') {
                      onUpdateSettings({ myLanguage: item.code });
                    } else {
                      onUpdateSettings({ remoteLanguage: item.code });
                    }
                    setLangPickerTarget(null);
                  }}
                >
                  <Text style={styles.modalRowText}>{item.label}</Text>
                </Pressable>
              )}
            />
            <Pressable
              style={styles.modalCancel}
              onPress={() => setLangPickerTarget(null)}
            >
              <Text style={styles.modalCancelText}>取消</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Contacts Picker Modal */}
      <Modal
        visible={contactsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setContactsModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { maxHeight: '78%' }]}>
            <Text style={styles.modalTitle}>选择通讯录联系人</Text>
            <TextInput
              style={styles.searchInput}
              value={contactSearch}
              onChangeText={setContactSearch}
              placeholder="搜索姓名或号码..."
              placeholderTextColor="#64748b"
            />
            <FlatList
              data={filteredContacts}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => (
                <Pressable
                  style={styles.modalRow}
                  onPress={() => {
                    onPhoneChange(item.phone);
                    setContactsModalVisible(false);
                  }}
                >
                  <Text style={styles.modalRowText}>{item.name}</Text>
                  <Text style={styles.contactPhoneSub}>{item.phone}</Text>
                </Pressable>
              )}
              ListEmptyComponent={
                <Text style={styles.emptyText}>未找到匹配的联系人号码</Text>
              }
            />
            <Pressable
              style={styles.modalCancel}
              onPress={() => setContactsModalVisible(false)}
            >
              <Text style={styles.modalCancelText}>关闭</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, paddingBottom: 32, gap: 14 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  brandTitle: { color: '#f8fafc', fontSize: 22, fontWeight: '700' },
  brandSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  settingsBtn: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  settingsBtnText: { color: '#e2e8f0', fontSize: 13, fontWeight: '600' },
  card: {
    backgroundColor: '#11182d',
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    borderRadius: 20,
    padding: 14,
  },
  modeRow: {
    flexDirection: 'row',
    backgroundColor: '#070b16',
    borderRadius: 14,
    padding: 4,
    gap: 4,
    marginBottom: 12,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: 'center',
  },
  modeBtnActive: { backgroundColor: '#0284c7' },
  modeBtnText: { color: '#94a3b8', fontSize: 12, fontWeight: '600' },
  modeBtnTextActive: { color: '#ffffff' },
  langRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  langBox: {
    flex: 1,
    backgroundColor: '#070b16',
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.2)',
    borderRadius: 12,
    padding: 10,
  },
  langTag: { color: '#94a3b8', fontSize: 11 },
  langVal: { color: '#f1f5f9', fontSize: 14, fontWeight: '600', marginTop: 2 },
  swapBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  swapText: { color: '#38bdf8', fontSize: 18, fontWeight: '700' },
  providerRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  providerLabel: { color: '#94a3b8', fontSize: 12 },
  providerPills: { flexDirection: 'row', gap: 8 },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#070b16',
  },
  pillActive: {
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56,189,248,0.18)',
  },
  pillText: { color: '#e2e8f0', fontSize: 12, fontWeight: '600' },
  copilotTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '700', marginBottom: 6 },
  copilotDesc: { color: '#cbd5e1', fontSize: 12.5, lineHeight: 19, marginBottom: 12 },
  cloneCard: {
    backgroundColor: '#070b16',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.45)',
    borderRadius: 16,
    padding: 12,
    gap: 10,
  },
  cloneHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cloneTitle: { color: '#e9d5ff', fontSize: 14, fontWeight: '700' },
  cloneStatus: { color: '#94a3b8', fontSize: 12, marginTop: 3 },
  cloneStatusReady: { color: '#86efac' },
  resetBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#1e293b',
  },
  resetBtnText: { color: '#cbd5e1', fontSize: 11 },
  scriptBox: {
    backgroundColor: '#11182d',
    borderRadius: 10,
    padding: 10,
    color: '#cbd5e1',
    fontSize: 12,
    lineHeight: 18,
  },
  cloneBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: '#7c3aed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cloneBtnRecording: { backgroundColor: '#dc2626' },
  cloneBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  phoneInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#070b16',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.2)',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  contactBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactBtnText: { fontSize: 18 },
  phoneInput: {
    flex: 1,
    color: '#ffffff',
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    paddingVertical: 6,
  },
  backspaceBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backspaceText: { color: '#f8fafc', fontSize: 16 },
  phoneHint: {
    color: '#94a3b8',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 14,
  },
  keypad: { gap: 10 },
  keypadRow: { flexDirection: 'row', gap: 10 },
  keyBtn: {
    flex: 1,
    height: 60,
    borderRadius: 16,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyBtnPressed: { backgroundColor: '#0284c7' },
  keyDigit: { color: '#ffffff', fontSize: 23, fontWeight: '600' },
  keySub: { color: '#94a3b8', fontSize: 10, letterSpacing: 1 },
  demoBox: { alignItems: 'center', paddingVertical: 24 },
  demoEmoji: { fontSize: 40, marginBottom: 10 },
  demoTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '700', marginBottom: 8 },
  demoDesc: {
    color: '#cbd5e1',
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  callBtn: {
    height: 56,
    borderRadius: 18,
    backgroundColor: '#16a34a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  callBtnDisabled: { opacity: 0.5 },
  callBtnText: { color: '#ffffff', fontSize: 17, fontWeight: '700' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#11182d',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 18,
    maxHeight: '65%',
  },
  modalTitle: {
    color: '#f8fafc',
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 12,
  },
  searchInput: {
    backgroundColor: '#070b16',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
    color: '#ffffff',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 10,
  },
  modalRow: {
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148,163,184,0.12)',
  },
  modalRowText: { color: '#f1f5f9', fontSize: 15, fontWeight: '600' },
  contactPhoneSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  emptyText: { color: '#94a3b8', textAlign: 'center', paddingVertical: 20 },
  modalCancel: {
    marginTop: 12,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#1e293b',
    alignItems: 'center',
  },
  modalCancelText: { color: '#e2e8f0', fontSize: 15, fontWeight: '600' },
});
