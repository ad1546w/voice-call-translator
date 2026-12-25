import WebSocket from 'ws';
import {
  generateCopilotSuggestions,
  type ConversationTurn,
} from '../ai/copilotService.js';
import { createTranslator } from '../ai/factory.js';
import type { RealtimeTranslator } from '../ai/translator.js';
import {
  pcm16ToTwilioUlawBase64,
  twilioUlawBase64ToPcm16,
} from '../audio/codec.js';
import type { AppConfig } from '../config.js';
import type {
  CallSessionConfig,
  CallState,
  TranscriptEvent,
} from '../types.js';
import { hangupTwilioCall } from './twilioClient.js';

const CLIENT_INPUT_SAMPLE_RATE = 16000;
const AI_OUTPUT_SAMPLE_RATE = 24000;

/**
 * Manages a single full-duplex translated call session.
 *
 * Phone Mode (Real PSTN Call):
 *   User Mic (16k PCM) -> Outbound AI (MyLang -> RemoteLang) -> 8k ulaw -> Twilio -> Remote Phone
 *   Remote Phone -> Twilio (8k ulaw) -> Inbound AI (RemoteLang -> MyLang) -> 24k PCM -> User Speaker
 *
 * Demo Mode (No Twilio required):
 *   User Mic (16k PCM) -> Outbound AI (MyLang -> RemoteLang) -> 24k PCM -> User Speaker
 */
export class CallSession {
  public readonly info: CallSessionConfig;
  public state: CallState = 'idle';
  public twilioCallSid: string | null = null;
  public createdAt = Date.now();

  private readonly appConfig: AppConfig;
  private clientWs: WebSocket | null = null;
  private twilioWs: WebSocket | null = null;
  private twilioStreamSid: string | null = null;

  private outboundTranslator: RealtimeTranslator | null = null;
  private inboundTranslator: RealtimeTranslator | null = null;
  private isMuted = false;
  private isListenPaused = false;
  private isClosed = false;
  private demoEchoGateUntil = 0;
  private copilotHistory: ConversationTurn[] = [];
  private copilotSuggestSeq = 0;
  private onEndedCallback?: (callId: string) => void;

  constructor(
    appConfig: AppConfig,
    info: CallSessionConfig,
    onEnded?: (callId: string) => void,
  ) {
    this.appConfig = appConfig;
    this.info = info;
    this.onEndedCallback = onEnded;
  }

  public setState(next: CallState, detail?: string): void {
    if (this.isClosed && next !== 'ended') return;
    this.state = next;
    this.sendClientControl({
      type: 'status',
      state: next,
      detail: detail || '',
      mode: this.info.mode,
      provider: this.info.provider,
      callId: this.info.callId,
    });
  }

  public attachClientSocket(ws: WebSocket): void {
    if (this.isClosed) {
      ws.close(1000, 'Call already ended');
      return;
    }

    this.clientWs = ws;
    this.setState(this.state === 'idle' ? 'dialing' : this.state, 'Client connected');

    ws.on('message', (data, isBinary) => {
      if (this.isClosed) return;
      if (isBinary) {
        if (this.isMuted || this.shouldGateDemoEcho()) return;
        const pcmBuf = Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer);
        if (this.info.mode === 'copilot') {
          if (this.isListenPaused) return;
          this.inboundTranslator?.sendAudioPcm16(pcmBuf, CLIENT_INPUT_SAMPLE_RATE);
        } else {
          this.outboundTranslator?.sendAudioPcm16(pcmBuf, CLIENT_INPUT_SAMPLE_RATE);
        }
      } else {
        this.handleClientControlMessage(data.toString('utf8'));
      }
    });

    ws.on('close', () => {
      if (!this.isClosed) {
        void this.end('Client disconnected');
      }
    });

    ws.on('error', (err) => {
      console.error(`[Call ${this.info.callId}] Client WS error:`, err.message);
    });

    // In demo or copilot mode, start AI session immediately without Twilio
    if (this.info.mode === 'demo') {
      void this.startDemoTranslators();
    } else if (this.info.mode === 'copilot') {
      void this.startCopilotListener();
    }
  }

  public attachTwilioSocket(ws: WebSocket): void {
    if (this.isClosed) {
      ws.close(1000, 'Call already ended');
      return;
    }

    this.twilioWs = ws;

    ws.on('message', (raw) => {
      if (this.isClosed) return;
      this.handleTwilioMessage(raw.toString('utf8'));
    });

    ws.on('close', () => {
      if (!this.isClosed) {
        void this.end('Remote party hung up');
      }
    });

    ws.on('error', (err) => {
      console.error(`[Call ${this.info.callId}] Twilio WS error:`, err.message);
    });
  }

  public handleTwilioStatusUpdate(callStatus: string): void {
    const normalized = callStatus.toLowerCase();
    if (normalized === 'initiated' || normalized === 'queued') {
      this.setState('dialing', '正在呼叫运营商...');
    } else if (normalized === 'ringing') {
      this.setState('ringing', '对方手机响铃中...');
    } else if (normalized === 'in-progress' || normalized === 'answered') {
      this.setState('connected', '对方已接听，实时同传启动中...');
    } else if (
      normalized === 'completed' ||
      normalized === 'busy' ||
      normalized === 'no-answer' ||
      normalized === 'failed' ||
      normalized === 'canceled'
    ) {
      void this.end(`通话结束 (${normalized})`);
    }
  }

  private async startCopilotListener(): Promise<void> {
    try {
      this.setState('dialing', '正在启动 Lossless 旁听与实时参谋引擎...');
      // In Copilot mode, the secondary device microphone listens to the REMOTE party's speakerphone
      // and translates remoteLanguage -> myLanguage as silent real-time bilingual captions.
      const listener = createTranslator({
        config: this.appConfig,
        provider: this.info.provider,
        direction: 'inbound',
        sourceLanguage: this.info.remoteLanguage,
        targetLanguage: this.info.myLanguage,
      });

      // Intentionally do NOT forward AI audio to client speaker to prevent speakerphone echo loops
      listener.on('transcript', (ev) => {
        this.forwardTranscript(ev);
        if (ev.isFinal && ev.role === 'original' && ev.text.trim().length > 1) {
          this.copilotHistory.push({ speaker: 'remote', text: ev.text.trim() });
          if (this.copilotHistory.length > 16) {
            this.copilotHistory.shift();
          }
          void this.refreshCopilotSuggestions();
        }
      });

      listener.on('error', (err) => {
        console.error(`[Call ${this.info.callId}] Copilot listener error:`, err.message);
        this.sendClientControl({ type: 'error', message: err.message });
      });

      this.inboundTranslator = listener;
      await listener.connect();
      this.setState(
        'connected',
        '旁听已就绪：主手机开免提，屏幕将实时翻译对方的话并生成「替我说」建议',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState('error', msg);
      await this.end(`旁听模式启动失败: ${msg}`);
    }
  }

  private async refreshCopilotSuggestions(): Promise<void> {
    const seq = ++this.copilotSuggestSeq;
    const suggestion = await generateCopilotSuggestions({
      config: this.appConfig,
      myLanguage: this.info.myLanguage,
      remoteLanguage: this.info.remoteLanguage,
      history: this.copilotHistory,
    });
    if (this.isClosed || seq !== this.copilotSuggestSeq || !suggestion) return;
    this.sendClientControl({
      type: 'copilot_suggestions',
      ...suggestion,
    });
  }

  private async startDemoTranslators(): Promise<void> {
    try {
      this.setState('dialing', '正在连接 AI 实时同传引擎...');
      const outbound = createTranslator({
        config: this.appConfig,
        provider: this.info.provider,
        direction: 'outbound',
        sourceLanguage: this.info.myLanguage,
        targetLanguage: this.info.remoteLanguage,
      });

      this.wireDemoTranslator(outbound);
      this.outboundTranslator = outbound;

      await outbound.connect();
      this.setState(
        'connected',
        '本地自测模式已就绪：请对着麦克风说话，你将实时听到翻译后的语音',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState('error', msg);
      await this.end(`AI 连接失败: ${msg}`);
    }
  }

  private async startPhoneTranslators(): Promise<void> {
    if (this.outboundTranslator || this.inboundTranslator) return;

    try {
      const outbound = createTranslator({
        config: this.appConfig,
        provider: this.info.provider,
        direction: 'outbound',
        sourceLanguage: this.info.myLanguage,
        targetLanguage: this.info.remoteLanguage,
      });

      const inbound = createTranslator({
        config: this.appConfig,
        provider: this.info.provider,
        direction: 'inbound',
        sourceLanguage: this.info.remoteLanguage,
        targetLanguage: this.info.myLanguage,
      });

      // Channel A: Me -> Remote Phone (Twilio)
      outbound.on('audio', (pcm24k) => {
        if (!this.twilioWs || this.twilioWs.readyState !== WebSocket.OPEN) return;
        if (!this.twilioStreamSid) return;
        const payload = pcm16ToTwilioUlawBase64(pcm24k, AI_OUTPUT_SAMPLE_RATE);
        this.twilioWs.send(
          JSON.stringify({
            event: 'media',
            streamSid: this.twilioStreamSid,
            media: { payload },
          }),
        );
      });

      outbound.on('interrupted', () => {
        if (
          this.twilioWs &&
          this.twilioWs.readyState === WebSocket.OPEN &&
          this.twilioStreamSid
        ) {
          this.twilioWs.send(
            JSON.stringify({
              event: 'clear',
              streamSid: this.twilioStreamSid,
            }),
          );
        }
      });

      outbound.on('transcript', (ev) => this.forwardTranscript(ev));
      outbound.on('error', (err) => {
        console.error(`[Call ${this.info.callId}] Outbound AI error:`, err.message);
        this.sendClientControl({ type: 'error', message: err.message });
      });

      // Channel B: Remote Phone (Twilio) -> Me (Client Browser)
      inbound.on('audio', (pcm24k) => {
        this.sendClientAudio(pcm24k);
      });

      inbound.on('interrupted', () => {
        this.sendClientControl({ type: 'clear_audio' });
      });

      inbound.on('transcript', (ev) => this.forwardTranscript(ev));
      inbound.on('error', (err) => {
        console.error(`[Call ${this.info.callId}] Inbound AI error:`, err.message);
        this.sendClientControl({ type: 'error', message: err.message });
      });

      this.outboundTranslator = outbound;
      this.inboundTranslator = inbound;

      await Promise.all([outbound.connect(), inbound.connect()]);
      this.setState('connected', '双工实时同传已建立');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState('error', msg);
      await this.end(`双工 AI 启动失败: ${msg}`);
    }
  }

  private shouldGateDemoEcho(): boolean {
    return this.info.mode === 'demo' && Date.now() < this.demoEchoGateUntil;
  }

  private wireDemoTranslator(translator: RealtimeTranslator): void {
    translator.on('audio', (pcm24k) => {
      // Prevent speaker-to-mic self-loopback during local speakerphone demo testing
      const chunkDurationMs = Math.ceil((pcm24k.byteLength / (AI_OUTPUT_SAMPLE_RATE * 2)) * 1000);
      const baseTime = Math.max(Date.now(), this.demoEchoGateUntil);
      this.demoEchoGateUntil = baseTime + chunkDurationMs + 700;
      this.sendClientAudio(pcm24k);
    });
    translator.on('interrupted', () => {
      this.sendClientControl({ type: 'clear_audio' });
    });
    translator.on('transcript', (ev) => this.forwardTranscript(ev));
    translator.on('error', (err) => {
      console.error(`[Call ${this.info.callId}] Demo AI error:`, err.message);
      this.sendClientControl({ type: 'error', message: err.message });
    });
  }

  private handleClientControlMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw) as Record<string, unknown>;
      if (msg.type === 'audio' && typeof msg.data === 'string') {
        if (this.isMuted || this.shouldGateDemoEcho()) return;
        const pcmBuf = Buffer.from(msg.data, 'base64');
        if (pcmBuf.byteLength > 0) {
          if (this.info.mode === 'copilot') {
            if (this.isListenPaused) return;
            this.inboundTranslator?.sendAudioPcm16(pcmBuf, CLIENT_INPUT_SAMPLE_RATE);
          } else {
            this.outboundTranslator?.sendAudioPcm16(pcmBuf, CLIENT_INPUT_SAMPLE_RATE);
          }
        }
      } else if (msg.type === 'pause_listen') {
        this.isListenPaused = Boolean(msg.paused);
      } else if (msg.type === 'copilot_spoken') {
        const spoken = String(msg.translatedText || msg.originalText || '').trim();
        if (spoken) {
          this.copilotHistory.push({ speaker: 'me', text: spoken });
          if (this.copilotHistory.length > 16) this.copilotHistory.shift();
        }
      } else if (msg.type === 'mute') {
        this.isMuted = Boolean(msg.muted);
        this.sendClientControl({ type: 'mute_ack', muted: this.isMuted });
      } else if (msg.type === 'hangup') {
        void this.end('你挂断了通话');
      }
    } catch {
      // ignore invalid control frames
    }
  }

  private handleTwilioMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const event = String(msg.event || '');
    if (event === 'start') {
      const start = msg.start as Record<string, unknown> | undefined;
      this.twilioStreamSid = start?.streamSid ? String(start.streamSid) : null;
      if (start?.callSid && !this.twilioCallSid) {
        this.twilioCallSid = String(start.callSid);
      }
      console.log(
        `[Call ${this.info.callId}] Twilio Media Stream started (streamSid=${this.twilioStreamSid})`,
      );
      void this.startPhoneTranslators();
      return;
    }

    if (event === 'media') {
      const media = msg.media as { payload?: string; track?: string } | undefined;
      if (!media?.payload) return;
      // Only translate inbound audio coming from the remote phone party
      if (media.track && media.track !== 'inbound') return;

      const pcm16k = twilioUlawBase64ToPcm16(media.payload, 16000);
      this.inboundTranslator?.sendAudioPcm16(pcm16k, 16000);
      return;
    }

    if (event === 'stop') {
      void this.end('对方已挂断');
    }
  }

  private forwardTranscript(event: TranscriptEvent): void {
    this.sendClientControl({
      type: 'transcript',
      ...event,
    });
  }

  private sendClientAudio(pcm24k: Buffer): void {
    if (this.clientWs && this.clientWs.readyState === WebSocket.OPEN) {
      this.clientWs.send(pcm24k, { binary: true });
    }
  }

  private sendClientControl(payload: Record<string, unknown>): void {
    if (this.clientWs && this.clientWs.readyState === WebSocket.OPEN) {
      this.clientWs.send(JSON.stringify(payload));
    }
  }

  public async end(reason = '通话已结束'): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    this.state = 'ended';

    this.sendClientControl({
      type: 'status',
      state: 'ended',
      detail: reason,
      callId: this.info.callId,
    });

    this.outboundTranslator?.close();
    this.outboundTranslator = null;
    this.inboundTranslator?.close();
    this.inboundTranslator = null;

    if (this.twilioCallSid) {
      const sid = this.twilioCallSid;
      this.twilioCallSid = null;
      await hangupTwilioCall({ config: this.appConfig, callSid: sid });
    }

    if (this.twilioWs) {
      try {
        this.twilioWs.close();
      } catch {
        // ignore
      }
      this.twilioWs = null;
    }

    if (this.clientWs) {
      try {
        this.clientWs.close(1000, reason);
      } catch {
        // ignore
      }
      this.clientWs = null;
    }

    this.onEndedCallback?.(this.info.callId);
  }
}
