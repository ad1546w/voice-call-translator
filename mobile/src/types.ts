export type AIProviderName = 'openai' | 'gemini';
export type CallMode = 'copilot' | 'phone' | 'demo';
export type CallState = 'idle' | 'dialing' | 'ringing' | 'connected' | 'ended' | 'error';
export type TranslationDirection = 'outbound' | 'inbound';

export interface CopilotSuggestion {
  intentSummary: string;
  warning?: string;
  replies: Array<{
    zh: string;
    targetText: string;
  }>;
}

export interface LanguageOption {
  code: string;
  label: string;
  englishName: string;
}

export interface ServerCapabilities {
  defaultProvider: AIProviderName;
  providers: {
    openai: boolean;
    gemini: boolean;
  };
  geminiBackend?: string;
  voiceCloneReady?: boolean;
  voiceCloneProvider?: 'fishaudio' | 'elevenlabs' | 'none';
  defaultClonedVoiceId?: string;
  twilioReady: boolean;
  twilioCredentialsPresent: boolean;
  defaultCallerId: string;
  requiresAccessToken: boolean;
  publicHost: string;
  publicHostIsLocal: boolean;
  languages: LanguageOption[];
}

export interface TranscriptItem {
  id: string;
  direction: TranslationDirection;
  role: 'original' | 'translated';
  text: string;
  subText?: string;
  tagOverride?: string;
  warningText?: string;
  isFinal: boolean;
  timestamp: number;
}

export interface AppSettings {
  serverUrl: string;
  accessToken: string;
  myLanguage: string;
  remoteLanguage: string;
  provider: AIProviderName;
  fromCallerId: string;
  clonedVoiceId: string;
  clonedVoiceName: string;
}

export const DEFAULT_LANGUAGES: LanguageOption[] = [
  { code: 'zh-CN', label: '中文（普通话）', englishName: 'Mandarin Chinese' },
  { code: 'en-US', label: 'English (英语)', englishName: 'English' },
  { code: 'ja-JP', label: '日本語 (日语)', englishName: 'Japanese' },
  { code: 'ko-KR', label: '한국어 (韩语)', englishName: 'Korean' },
  { code: 'es-ES', label: 'Español (西班牙语)', englishName: 'Spanish' },
  { code: 'fr-FR', label: 'Français (法语)', englishName: 'French' },
  { code: 'de-DE', label: 'Deutsch (德语)', englishName: 'German' },
  { code: 'ru-RU', label: 'Русский (俄语)', englishName: 'Russian' },
  { code: 'ar-SA', label: 'العربية (阿拉伯语)', englishName: 'Arabic' },
];
