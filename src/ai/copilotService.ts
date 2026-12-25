import type { AppConfig } from '../config.js';
import { hasVertexConfig } from '../config.js';
import {
  resolveLanguageName,
  type CopilotSuggestionPayload,
} from '../types.js';
import { getVertexAccessToken, parseServiceAccountJson } from './vertexAuth.js';

export interface ConversationTurn {
  speaker: 'remote' | 'me';
  text: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

async function callGeminiFlashJson(
  config: AppConfig,
  parts: GeminiPart[],
): Promise<string> {
  const payload = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0.3,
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
    if (!projectId || !token) {
      throw new Error('Vertex AI credentials incomplete');
    }
    const textModel = (process.env.VERTEX_TEXT_MODEL || 'gemini-3.1-flash-lite').trim();
    url = `https://aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/locations/global/publishers/google/models/${encodeURIComponent(textModel)}:generateContent`;
    headers.Authorization = `Bearer ${token}`;
  } else if (config.gemini.apiKey) {
    url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${encodeURIComponent(config.gemini.apiKey)}`;
  } else {
    throw new Error('Neither Vertex AI nor Gemini API key is configured');
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      `Gemini Flash error (${res.status}): ${data.error?.message || JSON.stringify(data)}`,
    );
  }

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini Flash returned empty content');
  }
  return text;
}

async function callOpenAIJson(
  config: AppConfig,
  systemPrompt: string,
  userPrompt: string,
): Promise<string> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openai.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };
  if (!res.ok || !data.choices?.[0]?.message?.content) {
    throw new Error(
      `OpenAI chat error (${res.status}): ${data.error?.message || JSON.stringify(data)}`,
    );
  }
  return data.choices[0].message.content;
}

function parseJsonLoose<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '');
  return JSON.parse(cleaned) as T;
}

/**
 * Generates Lossless-style real-time call copilot hints:
 * - 1-line Chinese intent summary of what the remote party is asking
 * - optional warning if irreversible / sensitive info (SSN, card, fees, cancellation) is involved
 * - 3 concise tap-to-speak suggested replies in target language + Chinese gloss
 */
export async function generateCopilotSuggestions(params: {
  config: AppConfig;
  myLanguage: string;
  remoteLanguage: string;
  history: ConversationTurn[];
}): Promise<CopilotSuggestionPayload | null> {
  const { config, myLanguage, remoteLanguage, history } = params;
  if (history.length === 0) return null;

  const myLangName = resolveLanguageName(myLanguage);
  const remoteLangName = resolveLanguageName(remoteLanguage);
  const transcriptText = history
    .slice(-8)
    .map((t) => `${t.speaker === 'remote' ? 'Remote' : 'Me'}: ${t.text}`)
    .join('\n');

  const prompt = [
    `You are a real-time phone call copilot assisting a ${myLangName} speaker on a live call with a ${remoteLangName} speaker (e.g. customer support, hotel, bank, or friend).`,
    `Based on the recent conversation below, return strict JSON with this exact schema:`,
    `{`,
    `  "intentSummary": "用简短一句中文总结对方刚才想让你做什么或问了什么（不超过25字）",`,
    `  "warning": "如果涉及扣费、销户、不可逆操作、核对敏感信息(验证码/卡号/生日)，写一句简短中文提醒；否则留空字符串",`,
    `  "replies": [`,
    `    { "zh": "简短中文意思（例如：好的，请帮我查询一下）", "targetText": "Natural spoken reply in ${remoteLangName}" },`,
    `    { "zh": "第二条不同意图的快捷回复中文", "targetText": "Second natural reply in ${remoteLangName}" },`,
    `    { "zh": "第三条备用回复（例如请对方说慢一点或重复）", "targetText": "Third natural reply in ${remoteLangName}" }`,
    `  ]`,
    `}`,
    ``,
    `Recent conversation:`,
    transcriptText,
  ].join('\n');

  try {
    let raw = '';
    if (hasVertexConfig(config) || config.gemini.apiKey) {
      raw = await callGeminiFlashJson(config, [{ text: prompt }]);
    } else if (config.openai.apiKey) {
      raw = await callOpenAIJson(
        config,
        'Return strict JSON only.',
        prompt,
      );
    } else {
      return null;
    }

    const parsed = parseJsonLoose<CopilotSuggestionPayload>(raw);
    if (!parsed || !Array.isArray(parsed.replies)) return null;
    return {
      intentSummary: String(parsed.intentSummary || '').trim(),
      warning: parsed.warning ? String(parsed.warning).trim() : '',
      replies: parsed.replies
        .filter((r) => r && r.targetText)
        .slice(0, 3)
        .map((r) => ({
          zh: String(r.zh || r.targetText).trim(),
          targetText: String(r.targetText).trim(),
        })),
    };
  } catch (err) {
    console.warn('[Copilot] Failed to generate suggestions:', err);
    return null;
  }
}

/**
 * Translates typed text (e.g. Chinese) into natural spoken target language (e.g. English)
 * for "Speak For Me" playback.
 */
export async function translateTextForSpeak(params: {
  config: AppConfig;
  text: string;
  sourceLanguage: string;
  targetLanguage: string;
}): Promise<{ originalText: string; translatedText: string }> {
  const { config, text, sourceLanguage, targetLanguage } = params;
  const clean = text.trim();
  if (!clean) {
    throw new Error('请输入要替你说的文字');
  }

  const src = resolveLanguageName(sourceLanguage);
  const dst = resolveLanguageName(targetLanguage);
  const prompt = [
    `Translate the user's intended phone reply from ${src} into natural, idiomatic, concise spoken ${dst}.`,
    `If the input is already in ${dst}, polish it lightly for natural phone speech without changing meaning.`,
    `Return strict JSON: { "translatedText": "..." }`,
    `Input: ${clean}`,
  ].join('\n');

  let raw = '';
  if (hasVertexConfig(config) || config.gemini.apiKey) {
    raw = await callGeminiFlashJson(config, [{ text: prompt }]);
  } else if (config.openai.apiKey) {
    raw = await callOpenAIJson(config, 'Return strict JSON only.', prompt);
  } else {
    return { originalText: clean, translatedText: clean };
  }

  const parsed = parseJsonLoose<{ translatedText?: string }>(raw);
  return {
    originalText: clean,
    translatedText: String(parsed.translatedText || clean).trim(),
  };
}

/**
 * Transcribes a push-to-talk audio clip (e.g. user speaking Chinese) and translates it directly
 * into natural spoken target language (e.g. English) in a single multimodal Gemini call.
 */
export async function transcribeAndTranslateAudio(params: {
  config: AppConfig;
  audioBase64: string;
  mimeType: string;
  sourceLanguage: string;
  targetLanguage: string;
}): Promise<{ originalText: string; translatedText: string }> {
  const { config, audioBase64, mimeType, sourceLanguage, targetLanguage } = params;
  const src = resolveLanguageName(sourceLanguage);
  const dst = resolveLanguageName(targetLanguage);

  if (hasVertexConfig(config) || config.gemini.apiKey) {
    const prompt = [
      `Listen to this short voice clip recorded by a phone user speaking ${src}.`,
      `1. Transcribe accurately what the speaker said in ${src} as "originalText".`,
      `2. Translate it into natural, polite, idiomatic spoken ${dst} ready to be read aloud on a phone call as "translatedText". Preserve first-person perspective.`,
      `3. If the audio is silent or unintelligible, return empty strings for both fields.`,
      `Return strict JSON: { "originalText": "...", "translatedText": "..." }`,
    ].join('\n');

    const raw = await callGeminiFlashJson(config, [
      { text: prompt },
      {
        inlineData: {
          mimeType: mimeType || 'audio/webm',
          data: audioBase64,
        },
      },
    ]);

    const parsed = parseJsonLoose<{
      originalText?: string;
      translatedText?: string;
    }>(raw);

    return {
      originalText: String(parsed.originalText || '').trim(),
      translatedText: String(parsed.translatedText || '').trim(),
    };
  }

  // OpenAI fallback via Whisper transcription + translation
  if (config.openai.apiKey) {
    const bytes = Buffer.from(audioBase64, 'base64');
    const form = new FormData();
    form.append('model', 'whisper-1');
    form.append(
      'file',
      new Blob([bytes], { type: mimeType || 'audio/webm' }),
      'speech.webm',
    );
    const trRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.openai.apiKey}` },
      body: form,
    });
    const trData = (await trRes.json()) as { text?: string };
    const originalText = String(trData.text || '').trim();
    if (!originalText) {
      return { originalText: '', translatedText: '' };
    }
    return translateTextForSpeak({
      config,
      text: originalText,
      sourceLanguage,
      targetLanguage,
    });
  }

  throw new Error('未配置 Gemini / Vertex AI 或 OpenAI 密钥，无法处理按住说话音频');
}
