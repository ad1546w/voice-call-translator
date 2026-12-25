import dotenv from 'dotenv';
import type { AIProviderName } from './types.js';

dotenv.config();

export interface AppConfig {
  port: number;
  publicHost: string;
  appAccessToken: string;
  outboundProxy: string;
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
    vertex: {
      serviceAccountJson: string;
      accessToken: string;
      projectId: string;
      location: string;
      model: string;
      apiVersion: string;
    };
  };
  twilio: {
    accountSid: string;
    authToken: string;
    phoneNumber: string;
    verifiedCallerId: string;
  };
  elevenlabs: {
    apiKey: string;
    modelId: string;
    defaultVoiceId: string;
  };
  fishAudio: {
    apiKey: string;
    model: string;
    defaultVoiceId: string;
  };
}

function normalizeProvider(raw: string | undefined): AIProviderName {
  if (raw?.toLowerCase() === 'gemini') return 'gemini';
  return 'openai';
}

export function loadConfig(): AppConfig {
  const autoCloudHost =
    process.env.PUBLIC_HOST ||
    process.env.RENDER_EXTERNAL_HOSTNAME ||
    process.env.RAILWAY_PUBLIC_DOMAIN ||
    (process.env.FLY_APP_NAME ? `${process.env.FLY_APP_NAME}.fly.dev` : '') ||
    'localhost:3000';

  return {
    port: Number(process.env.PORT || process.env.SERVER_PORT || 3000),
    publicHost: autoCloudHost
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, ''),
    appAccessToken: (process.env.APP_ACCESS_TOKEN || '').trim(),
    outboundProxy: (
      process.env.OUTBOUND_PROXY ||
      process.env.HTTPS_PROXY ||
      process.env.HTTP_PROXY ||
      ''
    ).trim(),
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
      vertex: {
        serviceAccountJson: (process.env.VERTEX_SERVICE_ACCOUNT_JSON || '').trim(),
        accessToken: (process.env.VERTEX_ACCESS_TOKEN || '').trim(),
        projectId: (process.env.VERTEX_PROJECT_ID || '').trim(),
        location: (process.env.VERTEX_LOCATION || 'us-central1').trim(),
        model: (
          process.env.VERTEX_LIVE_MODEL || 'gemini-live-2.5-flash-native-audio'
        ).trim(),
        apiVersion: (process.env.VERTEX_API_VERSION || 'v1beta1').trim(),
      },
    },
    twilio: {
      accountSid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
      authToken: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
      phoneNumber: (process.env.TWILIO_PHONE_NUMBER || '').trim(),
      verifiedCallerId: (process.env.TWILIO_VERIFIED_CALLER_ID || '').trim(),
    },
    elevenlabs: {
      apiKey: (process.env.ELEVENLABS_API_KEY || '').trim(),
      modelId: (process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2').trim(),
      defaultVoiceId: (process.env.ELEVENLABS_VOICE_ID || '').trim(),
    },
    fishAudio: {
      apiKey: (process.env.FISH_AUDIO_API_KEY || '').trim(),
      model: (process.env.FISH_AUDIO_MODEL || 's2.1-pro-free').trim(),
      defaultVoiceId: (process.env.FISH_AUDIO_VOICE_ID || '').trim(),
    },
  };
}

export function hasVertexConfig(config: AppConfig): boolean {
  const v = config.gemini.vertex;
  return Boolean(v.serviceAccountJson || (v.accessToken && v.projectId));
}

export function getCapabilityStatus(config: AppConfig) {
  const hasOpenAI = Boolean(config.openai.apiKey);
  const vertexReady = hasVertexConfig(config);
  const hasGemini = Boolean(config.gemini.apiKey || vertexReady);
  const defaultCallerId =
    config.twilio.verifiedCallerId || config.twilio.phoneNumber;
  const hasTwilio = Boolean(
    config.twilio.accountSid && config.twilio.authToken && defaultCallerId,
  );
  const isPublicHostLocal =
    config.publicHost.startsWith('localhost') ||
    config.publicHost.startsWith('127.0.0.1');

  const voiceCloneProvider = config.fishAudio.apiKey
    ? 'fishaudio'
    : config.elevenlabs.apiKey
      ? 'elevenlabs'
      : 'none';
  const defaultClonedVoiceId = config.fishAudio.apiKey
    ? config.fishAudio.defaultVoiceId
    : config.elevenlabs.defaultVoiceId;

  return {
    defaultProvider: config.aiProvider,
    providers: {
      openai: hasOpenAI,
      gemini: hasGemini,
    },
    geminiBackend: vertexReady ? 'vertex' : config.gemini.apiKey ? 'aistudio' : 'none',
    voiceCloneReady: voiceCloneProvider !== 'none',
    voiceCloneProvider,
    defaultClonedVoiceId,
    twilioReady: hasTwilio && !isPublicHostLocal,
    twilioCredentialsPresent: hasTwilio,
    defaultCallerId,
    requiresAccessToken: Boolean(config.appAccessToken),
    publicHost: config.publicHost,
    publicHostIsLocal: isPublicHostLocal,
  };
}
