import { HttpsProxyAgent } from 'https-proxy-agent';
import WebSocket from 'ws';
import { resamplePcm16Buffer } from '../audio/codec.js';
import {
  RealtimeTranslator,
  buildInterpreterPrompt,
  type TranslatorOptions,
} from './translator.js';

export interface GeminiLiveConfig extends TranslatorOptions {
  apiKey: string;
  model: string;
  proxyUrl?: string;
}

const GEMINI_INPUT_RATE = 16000;
const OUTPUT_STANDARD_RATE = 24000;

function parseRateFromMime(mimeType: string | undefined, fallback: number): number {
  if (!mimeType) return fallback;
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match) return fallback;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export class GeminiLiveTranslator extends RealtimeTranslator {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly proxyUrl?: string;
  private ws: WebSocket | null = null;
  private inputTranscriptBuffer = '';
  private outputTranscriptBuffer = '';

  constructor(config: GeminiLiveConfig) {
    super(config);
    this.apiKey = config.apiKey;
    this.model = config.model.startsWith('models/')
      ? config.model
      : `models/${config.model}`;
    this.proxyUrl = config.proxyUrl;
  }

  public async connect(): Promise<void> {
    if (!this.apiKey) {
      throw new Error('GEMINI_API_KEY is not configured in .env');
    }

    const url =
      `wss://generativelanguage.googleapis.com/ws/` +
      `google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` +
      `?key=${encodeURIComponent(this.apiKey)}`;

    const wsOptions: WebSocket.ClientOptions = {};
    if (this.proxyUrl) {
      wsOptions.agent = new HttpsProxyAgent(this.proxyUrl);
    } else {
      wsOptions.family = 4;
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url, wsOptions);
      this.ws = ws;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.terminate();
          reject(new Error('Timed out waiting for Gemini Live setupComplete'));
        }
      }, 15000);

      ws.on('open', () => {
        const instructions = buildInterpreterPrompt(
          this.options.sourceLanguage,
          this.options.targetLanguage,
        );

        const setupPayload = {
          setup: {
            model: this.model,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: this.options.voice,
                  },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: instructions }],
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        };

        ws.send(JSON.stringify(setupPayload));
      });

      ws.on('message', (data) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        } catch {
          return;
        }

        if (!settled && msg.setupComplete !== undefined) {
          settled = true;
          clearTimeout(timeout);
          this.isConnected = true;
          resolve();
          return;
        }

        this.handleServerMessage(msg);
      });

      ws.on('error', (err) => {
        clearTimeout(timeout);
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          settled = true;
          reject(error);
        } else {
          this.emit('error', error);
        }
      });

      ws.on('close', (code, reason) => {
        clearTimeout(timeout);
        this.isConnected = false;
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Gemini Live closed before setupComplete (code=${code}, reason=${reason.toString('utf8')})`,
            ),
          );
          return;
        }
        this.emit('close');
      });
    });
  }

  public sendAudioPcm16(pcmBuf: Buffer, sampleRate: number): void {
    if (
      this.isClosed ||
      !this.isConnected ||
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    if (pcmBuf.byteLength === 0) return;

    const pcm16k =
      sampleRate === GEMINI_INPUT_RATE
        ? pcmBuf
        : resamplePcm16Buffer(pcmBuf, sampleRate, GEMINI_INPUT_RATE);

    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          mediaChunks: [
            {
              mimeType: 'audio/pcm;rate=16000',
              data: pcm16k.toString('base64'),
            },
          ],
        },
      }),
    );
  }

  private handleServerMessage(msg: Record<string, unknown>): void {
    const serverContent = msg.serverContent as Record<string, unknown> | undefined;
    if (!serverContent) return;

    if (serverContent.interrupted) {
      this.outputTranscriptBuffer = '';
      this.emit('interrupted');
    }

    // Input (original speech) transcription
    const inputTr = serverContent.inputTranscription as { text?: string } | undefined;
    if (inputTr?.text) {
      this.inputTranscriptBuffer += inputTr.text;
      this.emit('transcript', {
        direction: this.options.direction,
        role: 'original',
        text: this.inputTranscriptBuffer.trim(),
        isFinal: false,
        timestamp: Date.now(),
      });
    }

    // Output (translated speech) transcription
    const outputTr = serverContent.outputTranscription as { text?: string } | undefined;
    if (outputTr?.text) {
      this.outputTranscriptBuffer += outputTr.text;
      this.emit('transcript', {
        direction: this.options.direction,
        role: 'translated',
        text: this.outputTranscriptBuffer.trim(),
        isFinal: false,
        timestamp: Date.now(),
      });
    }

    // Audio chunks from modelTurn.parts
    const modelTurn = serverContent.modelTurn as
      | { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> }
      | undefined;

    if (Array.isArray(modelTurn?.parts)) {
      for (const part of modelTurn.parts) {
        const inline = part.inlineData;
        if (inline?.data && inline.mimeType?.startsWith('audio/pcm')) {
          const rawPcm = Buffer.from(inline.data, 'base64');
          const rate = parseRateFromMime(inline.mimeType, OUTPUT_STANDARD_RATE);
          const pcm24k =
            rate === OUTPUT_STANDARD_RATE
              ? rawPcm
              : resamplePcm16Buffer(rawPcm, rate, OUTPUT_STANDARD_RATE);
          if (pcm24k.byteLength > 0) {
            this.emit('audio', pcm24k);
          }
        }
      }
    }

    // Turn completion: finalize transcripts
    if (serverContent.turnComplete) {
      if (this.inputTranscriptBuffer.trim()) {
        this.emit('transcript', {
          direction: this.options.direction,
          role: 'original',
          text: this.inputTranscriptBuffer.trim(),
          isFinal: true,
          timestamp: Date.now(),
        });
        this.inputTranscriptBuffer = '';
      }
      if (this.outputTranscriptBuffer.trim()) {
        this.emit('transcript', {
          direction: this.options.direction,
          role: 'translated',
          text: this.outputTranscriptBuffer.trim(),
          isFinal: true,
          timestamp: Date.now(),
        });
        this.outputTranscriptBuffer = '';
      }
    }
  }

  public close(): void {
    this.isClosed = true;
    this.isConnected = false;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }
}
