import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AppSettings } from '../types';

const SETTINGS_KEY = 'linguacall.settings.v1';

export const DEFAULT_SETTINGS: AppSettings = {
  serverUrl: '',
  accessToken: '',
  myLanguage: 'zh-CN',
  remoteLanguage: 'en-US',
  provider: 'gemini',
  fromCallerId: '',
  clonedVoiceId: '',
  clonedVoiceName: '',
};

export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveAppSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
