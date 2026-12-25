export type AIProviderName = 'openai' | 'gemini';

export type CallMode = 'phone' | 'demo' | 'copilot';

export type CallState =
  | 'idle'
  | 'dialing'
  | 'ringing'
  | 'connected'
  | 'ended'
  | 'error';

export type TranslationDirection = 'outbound' | 'inbound';

export interface LanguageOption {
  code: string;
  label: string;
  englishName: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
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

export function resolveLanguageName(codeOrName: string): string {
  const found = SUPPORTED_LANGUAGES.find(
    (l) => l.code.toLowerCase() === codeOrName.toLowerCase(),
  );
  return found ? found.englishName : codeOrName;
}

export interface TranscriptEvent {
  direction: TranslationDirection;
  role: 'original' | 'translated';
  text: string;
  isFinal: boolean;
  timestamp: number;
}

export interface CopilotSuggestionPayload {
  intentSummary: string;
  warning?: string;
  replies: Array<{
    zh: string;
    targetText: string;
  }>;
}

export interface CallSessionConfig {
  callId: string;
  mode: CallMode;
  provider: AIProviderName;
  myLanguage: string;
  remoteLanguage: string;
  toPhoneNumber?: string;
}
