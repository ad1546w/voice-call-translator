import type { AppConfig } from '../config.js';
import type { AIProviderName, TranslationDirection } from '../types.js';
import { GeminiLiveTranslator } from './geminiLive.js';
import { OpenAIRealtimeTranslator } from './openaiRealtime.js';
import type { RealtimeTranslator } from './translator.js';

export function createTranslator(params: {
  config: AppConfig;
  provider: AIProviderName;
  direction: TranslationDirection;
  sourceLanguage: string;
  targetLanguage: string;
}): RealtimeTranslator {
  const { config, provider, direction, sourceLanguage, targetLanguage } = params;

  if (provider === 'gemini') {
    return new GeminiLiveTranslator({
      apiKey: config.gemini.apiKey,
      model: config.gemini.model,
      vertex: config.gemini.vertex,
      proxyUrl: config.outboundProxy || undefined,
      direction,
      sourceLanguage,
      targetLanguage,
      voice:
        direction === 'outbound'
          ? config.gemini.voiceOutbound
          : config.gemini.voiceInbound,
    });
  }

  return new OpenAIRealtimeTranslator({
    apiKey: config.openai.apiKey,
    model: config.openai.model,
    proxyUrl: config.outboundProxy || undefined,
    direction,
    sourceLanguage,
    targetLanguage,
    voice:
      direction === 'outbound'
        ? config.openai.voiceOutbound
        : config.openai.voiceInbound,
  });
}
