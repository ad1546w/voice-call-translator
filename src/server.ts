import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import {
  transcribeAndTranslateAudio,
  translateTextForSpeak,
} from './ai/copilotService.js';
import {
  cloneUserVoice,
  synthesizeSpeakForMe,
} from './ai/voiceClone.js';
import { getCapabilityStatus, hasVertexConfig, loadConfig } from './config.js';
import { CallSession } from './call/callSession.js';
import {
  buildConnectStreamTwiml,
  listVerifiedCallerIds,
  placeOutboundCall,
} from './call/twilioClient.js';
import {
  SUPPORTED_LANGUAGES,
  type AIProviderName,
  type CallMode,
} from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

dns.setDefaultResultOrder('ipv4first');

const config = loadConfig();
const app = express();
const sessions = new Map<string, CallSession>();

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: false }));

// Enable CORS for native iOS/Android mobile clients
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Access-Token');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

function isAuthorizedRequest(tokenFromHeaderOrQuery: string | undefined): boolean {
  if (!config.appAccessToken) return true;
  return tokenFromHeaderOrQuery === config.appAccessToken;
}

app.use(express.static(PUBLIC_DIR));

// Health check & capability discovery for the mobile UI
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, activeCalls: sessions.size });
});

app.get('/api/config', (_req, res) => {
  res.json({
    ...getCapabilityStatus(config),
    languages: SUPPORTED_LANGUAGES,
  });
});

app.get('/api/twilio/caller-ids', async (req, res) => {
  if (!isAuthorizedRequest(req.header('x-access-token'))) {
    res.status(401).json({ error: '无效的访问令牌 (X-Access-Token)' });
    return;
  }
  const verified = await listVerifiedCallerIds(config);
  res.json({
    defaultCallerId: config.twilio.verifiedCallerId || config.twilio.phoneNumber,
    purchasedNumber: config.twilio.phoneNumber,
    verifiedCallerIds: verified,
  });
});

// Clone user's own voice from a 15-30s recording (ElevenLabs Instant Voice Cloning)
app.post('/api/voice/clone', async (req, res) => {
  try {
    if (!isAuthorizedRequest(req.header('x-access-token'))) {
      res.status(401).json({ error: '访问令牌错误，请检查 APP_ACCESS_TOKEN' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const audioBase64 = String(body.audioBase64 || '').trim();
    const mimeType = String(body.mimeType || 'audio/webm').trim();
    const name = body.name ? String(body.name) : undefined;
    const referenceText = body.referenceText ? String(body.referenceText) : undefined;

    if (!audioBase64) {
      res.status(400).json({ error: '缺少录音数据 audioBase64' });
      return;
    }

    const result = await cloneUserVoice({
      config,
      audioBase64,
      mimeType,
      name,
      referenceText,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: msg });
  }
});

// Copilot "Speak For Me" (替我说): translate text or push-to-talk audio, then synthesize with cloned voice
app.post('/api/copilot/speak', async (req, res) => {
  try {
    if (!isAuthorizedRequest(req.header('x-access-token'))) {
      res.status(401).json({ error: '访问令牌错误，请检查 APP_ACCESS_TOKEN' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const sourceLanguage = String(body.sourceLanguage || 'zh-CN');
    const targetLanguage = String(body.targetLanguage || 'en-US');
    const voiceId = body.voiceId ? String(body.voiceId).trim() : undefined;
    const alreadyTranslated = Boolean(body.alreadyTranslated);

    let originalText = '';
    let translatedText = '';

    if (typeof body.audioBase64 === 'string' && body.audioBase64.trim()) {
      const mimeType = String(body.mimeType || 'audio/webm');
      const result = await transcribeAndTranslateAudio({
        config,
        audioBase64: body.audioBase64.trim(),
        mimeType,
        sourceLanguage,
        targetLanguage,
      });
      originalText = result.originalText;
      translatedText = result.translatedText;
    } else if (typeof body.text === 'string' && body.text.trim()) {
      if (alreadyTranslated) {
        originalText = String(body.originalText || body.text).trim();
        translatedText = body.text.trim();
      } else {
        const result = await translateTextForSpeak({
          config,
          text: body.text.trim(),
          sourceLanguage,
          targetLanguage,
        });
        originalText = result.originalText;
        translatedText = result.translatedText;
      }
    } else {
      res.status(400).json({ error: '请提供要说出的文字或录音' });
      return;
    }

    if (!translatedText) {
      res.status(400).json({ error: '未识别到清晰语音，请靠近麦克风重试' });
      return;
    }

    const synth = await synthesizeSpeakForMe({
      config,
      text: translatedText,
      voiceId,
    });

    res.json({
      originalText,
      translatedText,
      audioBase64: synth.audioBase64,
      mimeType: synth.mimeType,
      usedClonedVoice: synth.usedClonedVoice,
      engine: synth.engine,
      fallbackReason: synth.fallbackReason,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Create a new call session (real PSTN phone call, local Demo loopback, or Lossless Copilot mode)
app.post('/api/calls', async (req, res) => {
  try {
    if (!isAuthorizedRequest(req.header('x-access-token'))) {
      res.status(401).json({ error: '访问令牌错误，请在 App 设置中填写正确的 APP_ACCESS_TOKEN' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const mode: CallMode =
      body.mode === 'demo'
        ? 'demo'
        : body.mode === 'copilot'
          ? 'copilot'
          : 'phone';
    const provider: AIProviderName =
      body.provider === 'gemini' || body.provider === 'openai'
        ? body.provider
        : config.aiProvider;
    const myLanguage = String(body.myLanguage || 'zh-CN');
    const remoteLanguage = String(body.remoteLanguage || 'en-US');
    const toPhoneNumber = body.toPhoneNumber
      ? String(body.toPhoneNumber).trim()
      : '';
    const fromCallerId = body.fromCallerId
      ? String(body.fromCallerId).trim()
      : undefined;

    // Verify selected AI provider key exists
    if (provider === 'openai' && !config.openai.apiKey) {
      res.status(400).json({
        error: '未配置 OPENAI_API_KEY，请在项目根目录创建 .env 并填写 API Key',
      });
      return;
    }
    if (provider === 'gemini' && !config.gemini.apiKey && !hasVertexConfig(config)) {
      res.status(400).json({
        error: '未配置 GEMINI_API_KEY 或 VERTEX_SERVICE_ACCOUNT_JSON，请检查环境变量配置',
      });
      return;
    }

    if (mode === 'phone') {
      if (!/^\+[1-9]\d{6,14}$/.test(toPhoneNumber)) {
        res.status(400).json({
          error: '请输入 E.164 格式的国际手机号（例如 +14155552671 或 +8613800138000）',
        });
        return;
      }
    }

    const callId = crypto.randomUUID();
    const session = new CallSession(
      config,
      {
        callId,
        mode,
        provider,
        myLanguage,
        remoteLanguage,
        toPhoneNumber: mode === 'phone' ? toPhoneNumber : undefined,
      },
      (endedId) => {
        sessions.delete(endedId);
      },
    );

    sessions.set(callId, session);

    if (mode === 'phone') {
      try {
        const result = await placeOutboundCall({
          config,
          callId,
          toPhoneNumber,
          fromCallerId,
        });
        session.twilioCallSid = result.callSid;
        session.setState('dialing', `正在拨打 ${toPhoneNumber}...`);
      } catch (err) {
        sessions.delete(callId);
        const msg = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: msg });
        return;
      }
    } else if (mode === 'copilot') {
      session.setState('dialing', '正在初始化 Lossless 旁听与替我说...');
    } else {
      session.setState('dialing', '正在初始化本地同传测试...');
    }

    res.json({
      callId,
      mode,
      provider,
      callSid: session.twilioCallSid,
      state: session.state,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Hang up an active call
app.post('/api/calls/:callId/hangup', async (req, res) => {
  if (!isAuthorizedRequest(req.header('x-access-token'))) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const session = sessions.get(req.params.callId);
  if (!session) {
    res.json({ ok: true, message: 'Call already ended' });
    return;
  }
  await session.end('通话已挂断');
  res.json({ ok: true });
});

// Twilio Voice Webhook: returns TwiML that opens a bidirectional Media Stream
app.post('/twilio/voice', (req, res) => {
  const callId = String(req.query.callId || '');
  const session = sessions.get(callId);
  if (!session) {
    res
      .type('text/xml')
      .send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    return;
  }

  const host = config.publicHost || req.headers.host || `localhost:${config.port}`;
  const twiml = buildConnectStreamTwiml(host, callId);
  res.type('text/xml').send(twiml);
});

// Twilio Call Status Callback
app.post('/twilio/status', (req, res) => {
  const callId = String(req.query.callId || '');
  const callStatus = String((req.body as Record<string, unknown>)?.CallStatus || '');
  const session = sessions.get(callId);
  if (session && callStatus) {
    session.handleTwilioStatusUpdate(callStatus);
  }
  res.status(204).end();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const urlObj = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  const clientMatch = /^\/ws\/client\/([^/]+)$/.exec(pathname);
  const twilioMatch = /^\/ws\/twilio\/([^/]+)$/.exec(pathname);

  if (!clientMatch && !twilioMatch) {
    socket.destroy();
    return;
  }

  const callId = decodeURIComponent((clientMatch || twilioMatch)![1]);
  if (clientMatch) {
    const token =
      urlObj.searchParams.get('token') ||
      (typeof request.headers['x-access-token'] === 'string'
        ? request.headers['x-access-token']
        : undefined);
    if (!isAuthorizedRequest(token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
  }
  const session = sessions.get(callId);
  if (!session) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    if (clientMatch) {
      session.attachClientSocket(ws);
    } else {
      session.attachTwilioSocket(ws);
    }
  });
});

server.listen(config.port, () => {
  const caps = getCapabilityStatus(config);
  console.log(`\n==================================================`);
  console.log(`  Voice Call Translator MVP running on port ${config.port}`);
  console.log(`  Open in browser: http://localhost:${config.port}`);
  console.log(`  Public Host    : ${caps.publicHost}`);
  console.log(`  OpenAI Realtime: ${caps.providers.openai ? 'READY' : 'NOT CONFIGURED'}`);
  console.log(
    `  Gemini Live    : ${caps.providers.gemini ? `READY (${caps.geminiBackend})` : 'NOT CONFIGURED'}`,
  );
  console.log(
    `  Voice Cloning  : ${caps.voiceCloneReady ? `READY (${caps.voiceCloneProvider})` : 'FALLBACK TTS (set FISH_AUDIO_API_KEY to clone your voice)'}`,
  );
  console.log(`  Twilio PSTN    : ${caps.twilioReady ? 'READY' : 'NOT READY (Demo Mode available)'}`);
  console.log(`==================================================\n`);

  // Diagnostic: log outbound IPv4 country so region blocks are immediately visible
  fetch('https://ipinfo.io/json')
    .then((r) => r.json())
    .then((info: Record<string, unknown>) => {
      console.log(
        `[Network] Outbound IPv4 egress: country=${String(info.country || '?')} region=${String(info.region || '?')} org=${String(info.org || '?')}`,
      );
    })
    .catch(() => {});
});
