import dotenv from 'dotenv';
import type { AIProviderName } from './types.js';

dotenv.config();

export interface AppConfig {
  port: number;
  publicHost: string;
  appAccessToken: string;
  aiProvider: AIProviderName;
  openai: {
    apiKey: string;
    model: string;
    voiceOutbound: string;
    voiceInbound: string;
  };
  gemini: {
    apiKey: string;
    model: string;
    voiceOutbound: string;
    voiceInbound: string;
  };
  twilio: {
    accountSid: string;
    authToken: string;
    phoneNumber: string;
    verifiedCallerId: string;
  };
}

function normalizeProvider(raw: string | undefined): AIProviderName {
  if (raw?.toLowerCase() === 'gemini') return 'gemini';
  return 'openai';
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT || 3000),
    publicHost: (process.env.PUBLIC_HOST || 'localhost:3000')
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, ''),
    appAccessToken: (process.env.APP_ACCESS_TOKEN || '').trim(),
    aiProvider: normalizeProvider(process.env.AI_PROVIDER),
    openai: {
      apiKey: (process.env.OPENAI_API_KEY || '').trim(),
      model: (process.env.OPENAI_REALTIME_MODEL || 'gpt-4o-realtime-preview').trim(),
      voiceOutbound: (process.env.OPENAI_VOICE_OUTBOUND || 'alloy').trim(),
      voiceInbound: (process.env.OPENAI_VOICE_INBOUND || 'shimmer').trim(),
    },
    gemini: {
      apiKey: (process.env.GEMINI_API_KEY || '').trim(),
      model: (
        process.env.GEMINI_LIVE_MODEL ||
        'models/gemini-2.5-flash-native-audio-preview-12-2025'
      ).trim(),
      voiceOutbound: (process.env.GEMINI_VOICE_OUTBOUND || 'Puck').trim(),
      voiceInbound: (process.env.GEMINI_VOICE_INBOUND || 'Aoede').trim(),
    },
    twilio: {
      accountSid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
      authToken: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
      phoneNumber: (process.env.TWILIO_PHONE_NUMBER || '').trim(),
      verifiedCallerId: (process.env.TWILIO_VERIFIED_CALLER_ID || '').trim(),
    },
  };
}

export function getCapabilityStatus(config: AppConfig) {
  const hasOpenAI = Boolean(config.openai.apiKey);
  const hasGemini = Boolean(config.gemini.apiKey);
  const defaultCallerId =
    config.twilio.verifiedCallerId || config.twilio.phoneNumber;
  const hasTwilio = Boolean(
    config.twilio.accountSid && config.twilio.authToken && defaultCallerId,
  );
  const isPublicHostLocal =
    config.publicHost.startsWith('localhost') ||
    config.publicHost.startsWith('127.0.0.1');

  return {
    defaultProvider: config.aiProvider,
    providers: {
      openai: hasOpenAI,
      gemini: hasGemini,
    },
    twilioReady: hasTwilio && !isPublicHostLocal,
    twilioCredentialsPresent: hasTwilio,
    defaultCallerId,
    requiresAccessToken: Boolean(config.appAccessToken),
    publicHost: config.publicHost,
    publicHostIsLocal: isPublicHostLocal,
  };
}
