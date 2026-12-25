import type { AppConfig } from '../config.js';
import { hasVertexConfig } from '../config.js';
import { getVertexAccessToken, parseServiceAccountJson } from './vertexAuth.js';

export interface VoiceCloneResult {
  voiceId: string;
  name: string;
}

export interface SpeechSynthResult {
  audioBase64: string;
  mimeType: string;
  usedClonedVoice: boolean;
  engine: 'elevenlabs' | 'openai-tts' | 'vertex-tts' | 'browser-fallback';
}

/**
 * Wraps raw 16-bit signed mono PCM bytes into a standard WAV file buffer so browsers & iOS play it natively.
 */
export function wrapPcm16AsWav(pcmBuf: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuf.byteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcmBuf.byteLength, 40);
  return Buffer.concat([header, pcmBuf]);
}

function guessExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'webm';
}

/**
 * Creates an Instant Voice Clone on ElevenLabs from a 15-30s user voice recording.
 */
export async function cloneVoiceWithElevenLabs(params: {
  config: AppConfig;
  audioBase64: string;
  mimeType: string;
  name?: string;
}): Promise<VoiceCloneResult> {
  const apiKey = params.config.elevenlabs.apiKey;
  if (!apiKey) {
    throw new Error(
      '未配置 ELEVENLABS_API_KEY。请在云端环境变量中填入 ElevenLabs API Key 以启用真人声纹克隆。',
    );
  }

  const audioBytes = Buffer.from(params.audioBase64, 'base64');
  if (audioBytes.byteLength < 1000) {
    throw new Error('录制的声音样本太短，请录制 15-25 秒清晰说话音频');
  }

  const ext = guessExtension(params.mimeType || 'audio/webm');
  const voiceName = params.name?.trim() || `LinguaCall-MyVoice-${Date.now().toString().slice(-4)}`;
  const form = new FormData();
  form.append('name', voiceName);
  form.append('description', 'Personal cloned voice created from LinguaCall Copilot');
  form.append('remove_background_noise', 'true');
  form.append(
    'files',
    new Blob([audioBytes], { type: params.mimeType || 'audio/webm' }),
    `sample.${ext}`,
  );

  const res = await fetch('https://api.elevenlabs.io/v1/voices/add', {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
    },
    body: form,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.voice_id !== 'string') {
    const detail = data.detail as Record<string, unknown> | string | undefined;
    const msg =
      typeof detail === 'string'
        ? detail
        : detail && typeof detail.message === 'string'
          ? detail.message
          : JSON.stringify(data);
    throw new Error(`ElevenLabs 声音克隆失败: ${msg}`);
  }

  return {
    voiceId: data.voice_id,
    name: voiceName,
  };
}

/**
 * Synthesizes spoken audio for "Speak For Me" (替我说):
 * 1) ElevenLabs cloned voice (if ELEVENLABS_API_KEY + voiceId available)
 * 2) OpenAI TTS (if OPENAI_API_KEY available)
 * 3) Vertex AI / Gemini TTS (if Vertex or Gemini key available)
 * 4) Graceful browser SpeechSynthesis fallback
 */
export async function synthesizeSpeakForMe(params: {
  config: AppConfig;
  text: string;
  voiceId?: string;
}): Promise<SpeechSynthResult> {
  const { config, text } = params;
  const effectiveVoiceId = (params.voiceId || config.elevenlabs.defaultVoiceId || '').trim();

  // 1) ElevenLabs Cloned Voice (Best quality + true user voice cloning across languages)
  if (config.elevenlabs.apiKey && effectiveVoiceId) {
    const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(effectiveVoiceId)}?output_format=mp3_44100_128`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'xi-api-key': config.elevenlabs.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: config.elevenlabs.modelId || 'eleven_multilingual_v2',
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.82,
          style: 0.15,
          use_speaker_boost: true,
        },
      }),
    });

    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      return {
        audioBase64: Buffer.from(arrayBuf).toString('base64'),
        mimeType: 'audio/mpeg',
        usedClonedVoice: true,
        engine: 'elevenlabs',
      };
    }
    const errText = await res.text().catch(() => '');
    console.warn(`[VoiceClone] ElevenLabs TTS failed (${res.status}): ${errText}`);
  }

  // 2) OpenAI TTS fallback
  if (config.openai.apiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.openai.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini-tts',
          voice: config.openai.voiceOutbound || 'alloy',
          input: text,
          response_format: 'mp3',
        }),
      });
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        return {
          audioBase64: Buffer.from(arrayBuf).toString('base64'),
          mimeType: 'audio/mpeg',
          usedClonedVoice: false,
          engine: 'openai-tts',
        };
      }
    } catch (err) {
      console.warn('[VoiceClone] OpenAI TTS fallback failed:', err);
    }
  }

  // 3) Vertex AI / Gemini TTS fallback (returns 24kHz PCM wrapped as WAV)
  try {
    const wavBase64 = await synthesizeWithGeminiTts(config, text);
    if (wavBase64) {
      return {
        audioBase64: wavBase64,
        mimeType: 'audio/wav',
        usedClonedVoice: false,
        engine: 'vertex-tts',
      };
    }
  } catch (err) {
    console.warn('[VoiceClone] Gemini/Vertex TTS fallback failed:', err);
  }

  // 4) Client-side Web Speech API fallback (zero failure guarantee)
  return {
    audioBase64: '',
    mimeType: '',
    usedClonedVoice: false,
    engine: 'browser-fallback',
  };
}

async function synthesizeWithGeminiTts(
  config: AppConfig,
  text: string,
): Promise<string | null> {
  const payload = {
    contents: [
      {
        role: 'user',
        parts: [{ text: `Read the following spoken phone reply naturally and clearly, outputting ONLY the exact words:\n${text}` }],
      },
    ],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: config.gemini.voiceOutbound || 'Puck',
          },
        },
      },
    },
  };

  let url = '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (hasVertexConfig(config)) {
    const v = config.gemini.vertex;
    let token = v.accessToken;
    let projectId = v.projectId;
    if (v.serviceAccountJson) {
      const creds = parseServiceAccountJson(v.serviceAccountJson);
      projectId = projectId || creds.project_id || '';
      if (!token) token = await getVertexAccessToken(creds);
    }
    if (!projectId || !token) return null;
    const ttsModel = (process.env.VERTEX_TTS_MODEL || 'gemini-2.5-flash-preview-tts').trim();
    url = `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/locations/global/publishers/google/models/${encodeURIComponent(ttsModel)}:generateContent`;
    headers.Authorization = `Bearer ${token}`;
  } else if (config.gemini.apiKey) {
    url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(config.gemini.apiKey)}`;
  } else {
    return null;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { data?: string; mimeType?: string };
        }>;
      };
    }>;
  };
  const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part?.inlineData?.data) return null;

  const mime = part.inlineData.mimeType || 'audio/pcm;rate=24000';
  const raw = Buffer.from(part.inlineData.data, 'base64');
  if (mime.includes('wav') || mime.includes('mpeg') || mime.includes('mp3')) {
    return part.inlineData.data;
  }
  const rateMatch = /rate=(\d+)/i.exec(mime);
  const rate = rateMatch ? Number(rateMatch[1]) : 24000;
  return wrapPcm16AsWav(raw, rate, 1).toString('base64');
}
