import { HttpsProxyAgent } from 'https-proxy-agent';
import WebSocket from 'ws';
import { resamplePcm16Buffer } from '../audio/codec.js';
import {
  RealtimeTranslator,
  buildInterpreterPrompt,
  type TranslatorOptions,
} from './translator.js';

export interface OpenAIRealtimeConfig extends TranslatorOptions {
  apiKey: string;
  model: string;
  proxyUrl?: string;
}

const OPENAI_PCM_RATE = 24000;

export class OpenAIRealtimeTranslator extends RealtimeTranslator {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly proxyUrl?: string;
  private ws: WebSocket | null = null;
  private translatedBuffer = '';

  constructor(config: OpenAIRealtimeConfig) {
    super(config);
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.proxyUrl = config.proxyUrl;
  }

  public async connect(): Promise<void> {
    if (!this.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured in .env');
    }

    const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.model)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (this.model.includes('preview')) {
      headers['OpenAI-Beta'] = 'realtime=v1';
    }

    const wsOptions: WebSocket.ClientOptions = { headers };
    if (this.proxyUrl) {
      wsOptions.agent = new HttpsProxyAgent(this.proxyUrl);
    }

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, wsOptions);
      this.ws = ws;

      const timeout = setTimeout(() => {
        if (!this.isConnected) {
          ws.terminate();
          reject(new Error('Timed out connecting to OpenAI Realtime API'));
        }
      }, 15000);

      ws.on('open', () => {
        clearTimeout(timeout);
        this.isConnected = true;
        this.sendSessionUpdate();
        resolve();
      });

      ws.on('message', (data) => {
        this.handleMessage(data);
      });

      ws.on('error', (err) => {
        clearTimeout(timeout);
        const error = err instanceof Error ? err : new Error(String(err));
        if (!this.isConnected) {
          reject(error);
        } else {
          this.emit('error', error);
        }
      });

      ws.on('close', () => {
        clearTimeout(timeout);
        this.isConnected = false;
        this.emit('close');
      });
    });
  }

  private sendSessionUpdate(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const instructions = buildInterpreterPrompt(
      this.options.sourceLanguage,
      this.options.targetLanguage,
    );

    const event = {
      type: 'session.update',
      session: {
        modalities: ['audio', 'text'],
        instructions,
        voice: this.options.voice,
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        input_audio_transcription: {
          model: 'whisper-1',
        },
        turn_detection: {
          type: 'server_vad',
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 450,
          create_response: true,
        },
        temperature: 0.6,
      },
    };

    this.ws.send(JSON.stringify(event));
  }

  public sendAudioPcm16(pcmBuf: Buffer, sampleRate: number): void {
    if (this.isClosed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (pcmBuf.byteLength === 0) return;

    const pcm24k =
      sampleRate === OPENAI_PCM_RATE
        ? pcmBuf
        : resamplePcm16Buffer(pcmBuf, sampleRate, OPENAI_PCM_RATE);

    this.ws.send(
      JSON.stringify({
        type: 'input_audio_buffer.append',
        audio: pcm24k.toString('base64'),
      }),
    );
  }

  private handleMessage(raw: WebSocket.RawData): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');

    // Audio delta (supports both preview and GA event names)
    if (
      (type === 'response.audio.delta' || type === 'response.output_audio.delta') &&
      typeof msg.delta === 'string'
    ) {
      const pcm24k = Buffer.from(msg.delta, 'base64');
      if (pcm24k.byteLength > 0) {
        this.emit('audio', pcm24k);
      }
      return;
    }

    // Translated transcript delta
    if (
      (type === 'response.audio_transcript.delta' ||
        type === 'response.output_audio_transcript.delta') &&
      typeof msg.delta === 'string'
    ) {
      this.translatedBuffer += msg.delta;
      this.emit('transcript', {
        direction: this.options.direction,
        role: 'translated',
        text: this.translatedBuffer,
        isFinal: false,
        timestamp: Date.now(),
      });
      return;
    }

    // Translated transcript done
    if (
      type === 'response.audio_transcript.done' ||
      type === 'response.output_audio_transcript.done'
    ) {
      const finalText =
        typeof msg.transcript === 'string'
          ? msg.transcript
          : this.translatedBuffer;
      this.translatedBuffer = '';
      if (finalText.trim()) {
        this.emit('transcript', {
          direction: this.options.direction,
          role: 'translated',
          text: finalText.trim(),
          isFinal: true,
          timestamp: Date.now(),
        });
      }
      return;
    }

    // Original speech transcription completed
    if (
      type === 'conversation.item.input_audio_transcription.completed' &&
      typeof msg.transcript === 'string'
    ) {
      const text = msg.transcript.trim();
      if (text) {
        this.emit('transcript', {
          direction: this.options.direction,
          role: 'original',
          text,
          isFinal: true,
          timestamp: Date.now(),
        });
      }
      return;
    }

    // Barge-in / speech start
    if (type === 'input_audio_buffer.speech_started') {
      this.emit('interrupted');
      return;
    }

    // Error event from OpenAI Realtime
    if (type === 'error') {
      const errObj = msg.error as Record<string, unknown> | undefined;
      const errMsg = errObj?.message
        ? String(errObj.message)
        : JSON.stringify(msg);
      this.emit('error', new Error(`OpenAI Realtime error: ${errMsg}`));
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
