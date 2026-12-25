import type { AIProviderName, CallMode, ServerCapabilities } from '../types';

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function buildClientWsUrl(
  baseUrl: string,
  callId: string,
  accessToken?: string,
): string {
  const normalized = normalizeBaseUrl(baseUrl);
  const wsBase = normalized.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const tokenQuery = accessToken
    ? `?token=${encodeURIComponent(accessToken.trim())}`
    : '';
  return `${wsBase}/ws/client/${encodeURIComponent(callId)}${tokenQuery}`;
}

function buildHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (accessToken?.trim()) {
    headers['X-Access-Token'] = accessToken.trim();
  }
  return headers;
}

export async function fetchServerConfig(
  baseUrl: string,
): Promise<ServerCapabilities> {
  const url = `${normalizeBaseUrl(baseUrl)}/api/config`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`服务器返回 HTTP ${res.status}`);
  }
  return (await res.json()) as ServerCapabilities;
}

export async function fetchVerifiedCallerIds(
  baseUrl: string,
  accessToken?: string,
): Promise<{
  defaultCallerId: string;
  purchasedNumber: string;
  verifiedCallerIds: Array<{ phoneNumber: string; friendlyName: string }>;
}> {
  const url = `${normalizeBaseUrl(baseUrl)}/api/twilio/caller-ids`;
  const res = await fetch(url, {
    headers: buildHeaders(accessToken),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `查询外显号码失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function createCall(params: {
  baseUrl: string;
  accessToken?: string;
  mode: CallMode;
  provider: AIProviderName;
  myLanguage: string;
  remoteLanguage: string;
  toPhoneNumber?: string;
  fromCallerId?: string;
}): Promise<{ callId: string; callSid?: string; state: string }> {
  const url = `${normalizeBaseUrl(params.baseUrl)}/api/calls`;
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(params.accessToken),
    body: JSON.stringify({
      mode: params.mode,
      provider: params.provider,
      myLanguage: params.myLanguage,
      remoteLanguage: params.remoteLanguage,
      toPhoneNumber: params.toPhoneNumber,
      fromCallerId: params.fromCallerId || undefined,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `发起通话失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function hangupCallApi(
  baseUrl: string,
  callId: string,
  accessToken?: string,
): Promise<void> {
  const url = `${normalizeBaseUrl(baseUrl)}/api/calls/${encodeURIComponent(callId)}/hangup`;
  await fetch(url, {
    method: 'POST',
    headers: buildHeaders(accessToken),
  }).catch(() => {});
}

export async function cloneVoiceApi(params: {
  baseUrl: string;
  accessToken?: string;
  audioBase64: string;
  mimeType: string;
  referenceText?: string;
}): Promise<{ voiceId: string; name: string; provider: string }> {
  const url = `${normalizeBaseUrl(params.baseUrl)}/api/voice/clone`;
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(params.accessToken),
    body: JSON.stringify({
      audioBase64: params.audioBase64,
      mimeType: params.mimeType,
      referenceText: params.referenceText,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `声音克隆失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function copilotSpeakApi(params: {
  baseUrl: string;
  accessToken?: string;
  text?: string;
  originalText?: string;
  alreadyTranslated?: boolean;
  audioBase64?: string;
  mimeType?: string;
  sourceLanguage: string;
  targetLanguage: string;
  voiceId?: string;
}): Promise<{
  originalText: string;
  translatedText: string;
  audioBase64: string;
  mimeType: string;
  usedClonedVoice: boolean;
  engine: string;
  fallbackReason?: string;
}> {
  const url = `${normalizeBaseUrl(params.baseUrl)}/api/copilot/speak`;
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(params.accessToken),
    body: JSON.stringify({
      text: params.text,
      originalText: params.originalText,
      alreadyTranslated: params.alreadyTranslated,
      audioBase64: params.audioBase64,
      mimeType: params.mimeType,
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      voiceId: params.voiceId || undefined,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `替我说失败 (HTTP ${res.status})`);
  }
  return data;
}
