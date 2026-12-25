import {
  NativeModule,
  requireOptionalNativeModule,
  type EventSubscription,
} from 'expo-modules-core';

export interface MicAudioEvent {
  pcmBase64: string;
  rms: number;
}

export interface SystemCallEvent {
  type: 'hangup' | 'mute';
  muted?: boolean;
}

type LinguaAudioEvents = {
  onMicAudio: (event: MicAudioEvent) => void;
  onSystemCallEvent: (event: SystemCallEvent) => void;
};

declare class LinguaAudioNativeModule extends NativeModule<LinguaAudioEvents> {
  startCallAudio(
    callId: string,
    handle: string,
    useCallKit: boolean,
    defaultToSpeaker: boolean,
  ): Promise<void>;
  reportCallConnected(): Promise<void>;
  stopCallAudio(): Promise<void>;
  playPcm24kBase64(pcmBase64: string): void;
  clearPlayback(): void;
  setMuted(muted: boolean): void;
  setSpeakerphone(enabled: boolean): Promise<void>;
}

const nativeModule =
  requireOptionalNativeModule<LinguaAudioNativeModule>('LinguaAudio');

export function isNativeAudioAvailable(): boolean {
  return nativeModule !== null;
}

export async function startCallAudio(params: {
  callId: string;
  handle: string;
  useCallKit: boolean;
  defaultToSpeaker: boolean;
}): Promise<void> {
  if (!nativeModule) {
    throw new Error(
      '原生音频模块 LinguaAudio 不可用。请使用打包后的 iOS App 运行（Expo Go 不含自定义 Swift 原生模块）。',
    );
  }
  await nativeModule.startCallAudio(
    params.callId,
    params.handle,
    params.useCallKit,
    params.defaultToSpeaker,
  );
}

export async function reportCallConnected(): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.reportCallConnected();
}

export async function stopCallAudio(): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.stopCallAudio();
}

export function playPcm24kBase64(pcmBase64: string): void {
  nativeModule?.playPcm24kBase64(pcmBase64);
}

export function clearPlayback(): void {
  nativeModule?.clearPlayback();
}

export function setNativeMuted(muted: boolean): void {
  nativeModule?.setMuted(muted);
}

export async function setSpeakerphone(enabled: boolean): Promise<void> {
  if (!nativeModule) return;
  await nativeModule.setSpeakerphone(enabled);
}

export function addMicAudioListener(
  listener: (event: MicAudioEvent) => void,
): EventSubscription {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onMicAudio', listener);
}

export function addSystemCallEventListener(
  listener: (event: SystemCallEvent) => void,
): EventSubscription {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onSystemCallEvent', listener);
}
