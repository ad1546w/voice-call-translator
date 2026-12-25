/**
 * Pure TypeScript audio codec & resampler for telephony <-> AI realtime bridges.
 *
 * - ITU-T G.711 mu-law (8kHz) <-> 16-bit signed linear PCM
 * - Linear interpolation resampler (e.g. 8kHz <-> 16kHz <-> 24kHz)
 * Zero native/C++ dependencies so it runs out-of-the-box on Windows, macOS, and Linux.
 */

const ULAW_BIAS = 0x84;
const ULAW_CLIP = 32635;

// Precompute 256-entry mu-law -> linear PCM16 lookup table (ITU-T G.711)
const ULAW_DECODE_TABLE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const ulaw = ~i & 0xff;
  const sign = ulaw & 0x80;
  const exponent = (ulaw >> 4) & 0x07;
  const mantissa = ulaw & 0x0f;
  let sample = ((mantissa << 3) + ULAW_BIAS) << exponent;
  sample -= ULAW_BIAS;
  ULAW_DECODE_TABLE[i] = sign ? -sample : sample;
}

/**
 * Encode a single 16-bit signed PCM sample into ITU-T G.711 mu-law byte.
 */
export function linearSampleToUlaw(sample: number): number {
  let sign = 0;
  let pcm = sample;
  if (pcm < 0) {
    sign = 0x80;
    pcm = -pcm;
  }
  if (pcm > ULAW_CLIP) {
    pcm = ULAW_CLIP;
  }
  pcm += ULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (pcm & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // find highest set bit
  }

  const mantissa = (pcm >> (exponent + 3)) & 0x0f;
  const ulawByte = ~(sign | (exponent << 4) | mantissa) & 0xff;
  return ulawByte;
}

/**
 * Decode G.711 mu-law buffer into signed 16-bit PCM Int16Array.
 */
export function ulawToPcm16(ulaw: Uint8Array): Int16Array {
  const out = new Int16Array(ulaw.length);
  for (let i = 0; i < ulaw.length; i++) {
    out[i] = ULAW_DECODE_TABLE[ulaw[i]];
  }
  return out;
}

/**
 * Encode signed 16-bit PCM Int16Array into G.711 mu-law Buffer.
 */
export function pcm16ToUlaw(pcm: Int16Array): Buffer {
  const out = Buffer.allocUnsafe(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    out[i] = linearSampleToUlaw(pcm[i]);
  }
  return out;
}

/**
 * Convert a Little-Endian PCM16 Buffer into an Int16Array safely (handling unaligned offsets).
 */
export function bufferToInt16(buf: Buffer): Int16Array {
  const sampleCount = Math.floor(buf.byteLength / 2);
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

/**
 * Convert an Int16Array into a Little-Endian PCM16 Buffer.
 */
export function int16ToBuffer(samples: Int16Array): Buffer {
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(samples[i], i * 2);
  }
  return out;
}

/**
 * Resample mono 16-bit PCM using linear interpolation.
 */
export function resamplePcm16(
  input: Int16Array,
  fromRate: number,
  toRate: number,
): Int16Array {
  if (fromRate === toRate || input.length === 0) {
    return input;
  }

  const ratio = fromRate / toRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Int16Array(outputLength);

  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;

    const s0 = input[idx0];
    const s1 = input[idx1];
    const interpolated = Math.round(s0 + (s1 - s0) * frac);
    output[i] = Math.max(-32768, Math.min(32767, interpolated));
  }

  return output;
}

/**
 * Convert raw PCM16 Buffer from one sample rate to another.
 */
export function resamplePcm16Buffer(
  pcmBuf: Buffer,
  fromRate: number,
  toRate: number,
): Buffer {
  if (fromRate === toRate || pcmBuf.byteLength === 0) {
    return pcmBuf;
  }
  const samples = bufferToInt16(pcmBuf);
  const resampled = resamplePcm16(samples, fromRate, toRate);
  return int16ToBuffer(resampled);
}

/**
 * Convert Twilio inbound base64 G.711 mu-law (8kHz) payload into PCM16 Buffer at targetRate.
 */
export function twilioUlawBase64ToPcm16(
  base64Payload: string,
  targetRate: number,
): Buffer {
  const ulaw = Buffer.from(base64Payload, 'base64');
  const pcm8k = ulawToPcm16(ulaw);
  const resampled = resamplePcm16(pcm8k, 8000, targetRate);
  return int16ToBuffer(resampled);
}

/**
 * Convert PCM16 Buffer at sourceRate into Twilio outbound base64 G.711 mu-law (8kHz) payload.
 */
export function pcm16ToTwilioUlawBase64(
  pcmBuf: Buffer,
  sourceRate: number,
): string {
  const samples = bufferToInt16(pcmBuf);
  const pcm8k = resamplePcm16(samples, sourceRate, 8000);
  const ulaw = pcm16ToUlaw(pcm8k);
  return ulaw.toString('base64');
}
