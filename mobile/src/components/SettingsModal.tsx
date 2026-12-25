import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { fetchServerConfig, fetchVerifiedCallerIds } from '../services/api';
import type { AppSettings, ServerCapabilities } from '../types';

interface SettingsModalProps {
  visible: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: AppSettings, caps: ServerCapabilities | null) => void;
}

export function SettingsModal({
  visible,
  settings,
  onClose,
  onSave,
}: SettingsModalProps) {
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [accessToken, setAccessToken] = useState(settings.accessToken);
  const [fromCallerId, setFromCallerId] = useState(settings.fromCallerId);
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [verifiedNumbers, setVerifiedNumbers] = useState<
    Array<{ phoneNumber: string; friendlyName: string }>
  >([]);
  const [latestCaps, setLatestCaps] = useState<ServerCapabilities | null>(null);

  const handleTestConnection = async () => {
    if (!serverUrl.trim()) {
      setStatusMsg('请填写你的后端公网 HTTPS 地址（例如 https://xxx.trycloudflare.com）');
      return;
    }
    setTesting(true);
    setStatusMsg('');
    try {
      const caps = await fetchServerConfig(serverUrl);
      setLatestCaps(caps);
      let msg = `连接成功！OpenAI:${caps.providers.openai ? '就绪' : '未配'} / Gemini:${caps.providers.gemini ? '就绪' : '未配'} / Twilio:${caps.twilioReady ? '就绪' : '未就绪'}`;

      try {
        const callerData = await fetchVerifiedCallerIds(serverUrl, accessToken);
        setVerifiedNumbers(callerData.verifiedCallerIds || []);
        if (!fromCallerId && callerData.defaultCallerId) {
          setFromCallerId(callerData.defaultCallerId);
        }
      } catch {
        // ignore if token required or Twilio not yet set
      }
      setStatusMsg(msg);
    } catch (err) {
      setStatusMsg(
        `连接失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    onSave(
      {
        ...settings,
        serverUrl: serverUrl.trim(),
        accessToken: accessToken.trim(),
        fromCallerId: fromCallerId.trim(),
      },
      latestCaps,
    );
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet">
      <View style={styles.root}>
        <View style={styles.topBar}>
          <Text style={styles.title}>服务器与外显号码设置</Text>
          <Pressable onPress={onClose}>
            <Text style={styles.closeText}>关闭</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.label}>后端服务器地址 (HTTPS)</Text>
          <TextInput
            style={styles.input}
            value={serverUrl}
            onChangeText={setServerUrl}
            placeholder="https://your-server.trycloudflare.com"
            placeholderTextColor="#64748b"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.hint}>
            填入运行后端服务的云服务器域名，或本地 cloudflared / ngrok 隧道地址。
          </Text>

          <Text style={styles.label}>访问令牌 (APP_ACCESS_TOKEN，可选)</Text>
          <TextInput
            style={styles.input}
            value={accessToken}
            onChangeText={setAccessToken}
            placeholder="若后端未设置可留空"
            placeholderTextColor="#64748b"
            autoCapitalize="none"
            secureTextEntry
          />

          <Text style={styles.label}>外显主叫号码 (Verified Caller ID，可选)</Text>
          <TextInput
            style={styles.input}
            value={fromCallerId}
            onChangeText={setFromCallerId}
            placeholder="+14155559999（留空则使用后端默认号码）"
            placeholderTextColor="#64748b"
            keyboardType="phone-pad"
          />
          <Text style={styles.hint}>
            在 Twilio 控制台 Verified Caller IDs 验证你自己的真实手机号后，填入此处即可在拨打海外号码时显示你自己的手机号。
          </Text>

          {verifiedNumbers.length > 0 ? (
            <View style={styles.verifiedBox}>
              <Text style={styles.verifiedTitle}>点选账号下已验证的个人手机号：</Text>
              {verifiedNumbers.map((item) => (
                <Pressable
                  key={item.phoneNumber}
                  style={styles.verifiedItem}
                  onPress={() => setFromCallerId(item.phoneNumber)}
                >
                  <Text style={styles.verifiedNum}>{item.phoneNumber}</Text>
                  <Text style={styles.verifiedName}>{item.friendlyName}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          <Pressable
            style={styles.testBtn}
            onPress={handleTestConnection}
            disabled={testing}
          >
            {testing ? (
              <ActivityIndicator color="#38bdf8" />
            ) : (
              <Text style={styles.testBtnText}>🔍 测试连接并拉取已验证号码</Text>
            )}
          </Pressable>

          {statusMsg ? <Text style={styles.statusMsg}>{statusMsg}</Text> : null}

          <Pressable style={styles.saveBtn} onPress={handleSave}>
            <Text style={styles.saveBtnText}>保存设置</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#070b16' },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  title: { color: '#f8fafc', fontSize: 18, fontWeight: '700' },
  closeText: { color: '#38bdf8', fontSize: 15, fontWeight: '600' },
  body: { padding: 18, gap: 10 },
  label: { color: '#e2e8f0', fontSize: 13, fontWeight: '600', marginTop: 8 },
  input: {
    backgroundColor: '#11182d',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    color: '#ffffff',
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  hint: { color: '#94a3b8', fontSize: 12, lineHeight: 18 },
  verifiedBox: {
    marginTop: 8,
    backgroundColor: '#11182d',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  verifiedTitle: { color: '#94a3b8', fontSize: 12 },
  verifiedItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148,163,184,0.12)',
  },
  verifiedNum: { color: '#38bdf8', fontWeight: '600' },
  verifiedName: { color: '#cbd5e1', fontSize: 12 },
  testBtn: {
    marginTop: 12,
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#38bdf8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  testBtnText: { color: '#38bdf8', fontSize: 14, fontWeight: '600' },
  statusMsg: {
    color: '#fde68a',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  saveBtn: {
    marginTop: 16,
    height: 50,
    borderRadius: 14,
    backgroundColor: '#0284c7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
});
