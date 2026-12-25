import {
  addMicAudioListener,
  addSystemCallEventListener,
  clearPlayback,
  playPcm24kBase64,
  reportCallConnected,
  setNativeMuted,
  setSpeakerphone,
  startCallAudio,
  stopCallAudio,
} from '../../modules/lingua-audio';
import type {
  AIProviderName,
  CallMode,
  CallState,
  CopilotSuggestion,
  TranscriptItem,
  TranslationDirection,
} from '../types';
import { arrayBufferToBase64 } from '../utils/base64';
import { buildClientWsUrl, createCall, hangupCallApi } from './api';

export interface CallManagerCallbacks {
  onStateChange: (state: CallState, detail: string) => void;
  onTranscript: (item: TranscriptItem) => void;
  onCopilotSuggestions?: (suggestion: CopilotSuggestion) => void;
  onMicLevel: (rms: number) => void;
  onMuteSync: (muted: boolean) => void;
  onEnded: (reason: string) => void;
}

export class MobileCallManager {
  private ws: WebSocket | null = null;
  private activeCallId: string | null = null;
  private serverUrl = '';
  private accessToken = '';
  private isMuted = false;
  private isEnded = false;
  private micSub: { remove: () => void } | null = null;
  private sysSub: { remove: () => void } | null = null;
  private readonly callbacks: CallManagerCallbacks;
  private activeTranscriptIds = new Map<string, string>();
  private seq = 0;

  constructor(callbacks: CallManagerCallbacks) {
    this.callbacks = callbacks;
  }

  public async start(params: {
    serverUrl: string;
    accessToken?: string;
    mode: CallMode;
    provider: AIProviderName;
    myLanguage: string;
    remoteLanguage: string;
    toPhoneNumber?: string;
    fromCallerId?: string;
  }): Promise<void> {
    this.isEnded = false;
    this.isMuted = false;
    this.serverUrl = params.serverUrl;
    this.accessToken = params.accessToken || '';
    this.activeTranscriptIds.clear();

    this.callbacks.onStateChange('dialing', '正在请求云端通话服务...');

    const created = await createCall({
      baseUrl: params.serverUrl,
      accessToken: params.accessToken,
      mode: params.mode,
      provider: params.provider,
      myLanguage: params.myLanguage,
      remoteLanguage: params.remoteLanguage,
      toPhoneNumber: params.toPhoneNumber,
      fromCallerId: params.fromCallerId,
    });

    this.activeCallId = created.callId;

    // Start native iOS AVAudioEngine + CallKit (if real phone call)
    await startCallAudio({
      callId: created.callId,
      handle: params.toPhoneNumber || 'LinguaCall',
      useCallKit: params.mode === 'phone',
      defaultToSpeaker: params.mode !== 'phone',
    });

    this.micSub = addMicAudioListener((event) => {
      this.callbacks.onMicLevel(this.isMuted ? 0 : event.rms);
      if (this.isMuted || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      // Send base64 PCM16 frame over JSON for 100% reliable React Native iOS WS framing
      this.ws.send(JSON.stringify({ type: 'audio', data: event.pcmBase64 }));
    });

    this.sysSub = addSystemCallEventListener((event) => {
      if (event.type === 'hangup') {
        void this.hangup('已通过系统通话界面挂断');
      } else if (event.type === 'mute' && typeof event.muted === 'boolean') {
        this.setMuted(event.muted, false);
        this.callbacks.onMuteSync(event.muted);
      }
    });

    const wsUrl = buildClientWsUrl(
      params.serverUrl,
      created.callId,
      params.accessToken,
    );
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const b64 = arrayBufferToBase64(event.data);
        playPcm24kBase64(b64);
        return;
      }

      if (typeof event.data !== 'string') return;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');
      if (type === 'status') {
        const nextState = String(msg.state || 'dialing') as CallState;
        const detail = String(msg.detail || '');
        this.callbacks.onStateChange(nextState, detail);
        if (nextState === 'connected') {
          void reportCallConnected();
        } else if (nextState === 'ended' || nextState === 'error') {
          void this.cleanup(detail || '通话已结束');
        }
      } else if (type === 'transcript') {
        this.handleTranscriptMessage(msg);
      } else if (type === 'copilot_suggestions') {
        this.callbacks.onCopilotSuggestions?.({
          intentSummary: String(msg.intentSummary || ''),
          warning: msg.warning ? String(msg.warning) : '',
          replies: Array.isArray(msg.replies)
            ? (msg.replies as Array<{ zh: string; targetText: string }>)
            : [],
        });
      } else if (type === 'clear_audio') {
        clearPlayback();
      } else if (type === 'error') {
        this.callbacks.onStateChange('error', String(msg.message || '未知错误'));
      }
    };

    ws.onerror = () => {
      if (!this.isEnded) {
        this.callbacks.onStateChange('error', '音频 WebSocket 连接中断');
      }
    };

    ws.onclose = () => {
      if (!this.isEnded) {
        void this.cleanup('通话连接已断开');
      }
    };
  }

  private handleTranscriptMessage(msg: Record<string, unknown>): void {
    const direction = (msg.direction === 'inbound'
      ? 'inbound'
      : 'outbound') as TranslationDirection;
    const role = msg.role === 'original' ? 'original' : 'translated';
    const isFinal = Boolean(msg.isFinal);
    const text = String(msg.text || '');
    const key = `${direction}:${role}`;

    let id = this.activeTranscriptIds.get(key);
    if (!id) {
      id = `tr-${++this.seq}`;
      this.activeTranscriptIds.set(key, id);
    }

    this.callbacks.onTranscript({
      id,
      direction,
      role,
      text,
      isFinal,
      timestamp: Number(msg.timestamp || Date.now()),
    });

    if (isFinal) {
      this.activeTranscriptIds.delete(key);
    }
  }

  public setMuted(muted: boolean, syncNative = true): void {
    this.isMuted = muted;
    if (syncNative) {
      setNativeMuted(muted);
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'mute', muted }));
    }
  }

  public setListenPaused(paused: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'pause_listen', paused }));
    }
  }

  public notifyCopilotSpoken(originalText: string, translatedText: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'copilot_spoken',
          originalText,
          translatedText,
        }),
      );
    }
  }

  public async setSpeaker(enabled: boolean): Promise<void> {
    await setSpeakerphone(enabled);
  }

  public async hangup(reason = '你挂断了通话'): Promise<void> {
    const callId = this.activeCallId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'hangup' }));
      } catch {
        // ignore
      }
    }
    await this.cleanup(reason);
    if (callId && this.serverUrl) {
      await hangupCallApi(this.serverUrl, callId, this.accessToken);
    }
  }

  private async cleanup(reason: string): Promise<void> {
    if (this.isEnded) return;
    this.isEnded = true;

    this.micSub?.remove();
    this.micSub = null;
    this.sysSub?.remove();
    this.sysSub = null;

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    clearPlayback();
    await stopCallAudio().catch(() => {});
    this.activeCallId = null;
    this.callbacks.onEnded(reason);
  }
}
