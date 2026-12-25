import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  bufferToInt16,
  int16ToBuffer,
  pcm16ToTwilioUlawBase64,
  pcm16ToUlaw,
  resamplePcm16,
  twilioUlawBase64ToPcm16,
  ulawToPcm16,
} from '../dist/audio/codec.js';
import { buildInterpreterPrompt } from '../dist/ai/translator.js';
import {
  buildVertexModelResourceName,
  createSignedServiceAccountJwt,
  parseServiceAccountJson,
} from '../dist/ai/vertexAuth.js';
import { buildConnectStreamTwiml } from '../dist/call/twilioClient.js';

test('G.711 mu-law roundtrip preserves sine wave shape with low quantization error', () => {
  const sampleCount = 160; // 20ms @ 8kHz
  const original = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    original[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 8000) * 16000);
  }

  const encoded = pcm16ToUlaw(original);
  assert.equal(encoded.length, sampleCount);

  const decoded = ulawToPcm16(encoded);
  assert.equal(decoded.length, sampleCount);

  let maxError = 0;
  for (let i = 0; i < sampleCount; i++) {
    maxError = Math.max(maxError, Math.abs(decoded[i] - original[i]));
  }
  // Standard G.711 8-bit logarithmic quantization error at ~16000 amplitude is < 600
  assert.ok(maxError < 600, `Unexpectedly high mu-law roundtrip error: ${maxError}`);
});

test('Resampling 8kHz -> 16kHz -> 24kHz produces expected sample lengths', () => {
  const pcm8k = new Int16Array(80); // 10ms @ 8kHz
  const pcm16k = resamplePcm16(pcm8k, 8000, 16000);
  const pcm24k = resamplePcm16(pcm16k, 16000, 24000);

  assert.equal(pcm16k.length, 160);
  assert.equal(pcm24k.length, 240);
});

test('Twilio mu-law base64 helpers roundtrip PCM16 buffers cleanly', () => {
  const pcm24k = new Int16Array(480); // 20ms @ 24kHz
  for (let i = 0; i < pcm24k.length; i++) {
    pcm24k[i] = Math.round(Math.sin((2 * Math.PI * 600 * i) / 24000) * 12000);
  }

  const b64 = pcm16ToTwilioUlawBase64(int16ToBuffer(pcm24k), 24000);
  const ulawBytes = Buffer.from(b64, 'base64');
  assert.equal(ulawBytes.length, 160); // 20ms @ 8kHz

  const restoredPcm16k = bufferToInt16(twilioUlawBase64ToPcm16(b64, 16000));
  assert.equal(restoredPcm16k.length, 320); // 20ms @ 16kHz
});

test('buildConnectStreamTwiml generates valid bidirectional Connect Stream XML', () => {
  const xml = buildConnectStreamTwiml('demo.example.com', 'call-123');
  assert.match(xml, /<Connect>/);
  assert.match(xml, /<Stream url="wss:\/\/demo\.example\.com\/ws\/twilio\/call-123" \/>/);
});

test('buildInterpreterPrompt resolves language names and enforces interpreter rules', () => {
  const prompt = buildInterpreterPrompt('zh-CN', 'en-US');
  assert.match(prompt, /Mandarin Chinese/);
  assert.match(prompt, /English/);
  assert.match(prompt, /ONLY/i);
  assert.doesNotMatch(prompt, /output nothing/i);
});

test('Vertex AI service account JSON parsing (raw & base64), JWT signing, and resource path', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const rawJson = JSON.stringify({
    client_email: 'voice-bot@my-gcp-proj.iam.gserviceaccount.com',
    private_key: privateKey,
    project_id: 'my-gcp-proj',
  });

  const parsedRaw = parseServiceAccountJson(rawJson);
  assert.equal(parsedRaw.project_id, 'my-gcp-proj');

  const parsedB64 = parseServiceAccountJson(
    Buffer.from(rawJson, 'utf8').toString('base64'),
  );
  assert.equal(parsedB64.client_email, parsedRaw.client_email);

  const jwt = createSignedServiceAccountJwt(parsedB64, 1700000000);
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sig = Buffer.from(
    parts[2].replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  );
  assert.equal(verifier.verify(publicKey, sig), true);

  assert.equal(
    buildVertexModelResourceName({
      projectId: 'my-gcp-proj',
      location: 'us-central1',
      modelId: 'gemini-live-2.5-flash-native-audio',
    }),
    'projects/my-gcp-proj/locations/us-central1/publishers/google/models/gemini-live-2.5-flash-native-audio',
  );
});
