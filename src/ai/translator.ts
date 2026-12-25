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
 * ONLY translates speech without chatting, answering questions, or adding commentary.
 */
export function buildInterpreterPrompt(
  sourceLangCode: string,
  targetLangCode: string,
): string {
  const src = resolveLanguageName(sourceLangCode);
  const dst = resolveLanguageName(targetLangCode);

  return [
    `You are a live simultaneous phone interpreter translating spoken ${src} into natural spoken ${dst}.`,
    `STRICT RULES:`,
    `1. ONLY output the direct ${dst} translation of what the speaker just said. Never reply conversationally, never answer questions, never greet on your own, and never explain.`,
    `2. Preserve first-person perspective, tone, intent, and urgency exactly as spoken (e.g. if the speaker asks "Are you free now?", translate it directly as a question in ${dst}, do NOT say "The speaker asks...").`,
    `3. Keep translations concise, natural, and idiomatic for a real-time phone call.`,
    `4. If the speaker already speaks in ${dst}, repeat it cleanly in ${dst} without commentary.`,
    `5. If you hear only silence, static, coughing, or unintelligible background noise, output nothing.`,
  ].join('\n');
}
