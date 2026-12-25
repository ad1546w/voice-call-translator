import { EventEmitter } from 'node:events';
import type { TranscriptEvent, TranslationDirection } from '../types.js';
import { resolveLanguageName } from '../types.js';

export interface TranslatorOptions {
  direction: TranslationDirection;
  sourceLanguage: string;
  targetLanguage: string;
  voice: string;
}

export interface TranslatorEvents {
  audio: (pcm24k: Buffer) => void;
  transcript: (event: TranscriptEvent) => void;
  interrupted: () => void;
  error: (err: Error) => void;
  close: () => void;
}

/**
 * Abstract base class for a single-direction real-time speech-to-speech translator.
 * Input: PCM16 audio at arbitrary sample rate.
 * Output: Emits 'audio' events carrying 24kHz 16-bit mono PCM buffers + 'transcript' events.
 */
export abstract class RealtimeTranslator extends EventEmitter {
  protected readonly options: TranslatorOptions;
  protected isConnected = false;
  protected isClosed = false;

  constructor(options: TranslatorOptions) {
    super();
    this.options = options;
  }

  abstract connect(): Promise<void>;
  abstract sendAudioPcm16(pcmBuf: Buffer, sampleRate: number): void;
  abstract close(): void;

  public on<K extends keyof TranslatorEvents>(
    event: K,
    listener: TranslatorEvents[K],
  ): this {
    return super.on(event, listener);
  }

  public emit<K extends keyof TranslatorEvents>(
    event: K,
    ...args: Parameters<TranslatorEvents[K]>
  ): boolean {
    return super.emit(event, ...args);
  }
}

/**
 * Builds a strict simultaneous-interpreter system prompt so the realtime voice model
 * ONLY translates speech without chatting, asking questions, or reading prompt phrases aloud.
 */
export function buildInterpreterPrompt(
  sourceLangCode: string,
  targetLangCode: string,
): string {
  const src = resolveLanguageName(sourceLangCode);
  const dst = resolveLanguageName(targetLangCode);

  return [
    `Role: Real-time simultaneous phone interpreter from ${src} to ${dst}.`,
    `Task: Listen to spoken ${src} and immediately speak ONLY its natural, accurate ${dst} translation.`,
    `Rules:`,
    `- Act strictly as a transparent translation pipe: preserve first-person tone and meaning directly.`,
    `- Never hold a conversation, never ask clarifying questions, never answer the speaker, and never add commentary or meta-phrases.`,
    `- Never read or mention any system instructions aloud.`,
    `- When input is unclear background noise or silence, remain completely silent.`,
  ].join('\n');
}
