const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Uint8Array(256);
for (let i = 0; i < CHARS.length; i++) {
  LOOKUP[CHARS.charCodeAt(i)] = i;
}

/**
 * Pure JS base64 encoder for ArrayBuffer / Uint8Array (Hermes & JSC safe, zero Node polyfills).
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const len = bytes.length;
  let out = '';

  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;

    out += CHARS[b0 >> 2];
    out += CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < len ? CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < len ? CHARS[b2 & 63] : '=';
  }

  return out;
}

/**
 * Pure JS base64 decoder returning Uint8Array for binary WebSocket transmission.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/=+$/, '');
  const len = clean.length;
  const outLen = Math.floor((len * 3) / 4);
  const bytes = new Uint8Array(outLen);

  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const e0 = LOOKUP[clean.charCodeAt(i)];
    const e1 = LOOKUP[clean.charCodeAt(i + 1)];
    const e2 = i + 2 < len ? LOOKUP[clean.charCodeAt(i + 2)] : 0;
    const e3 = i + 3 < len ? LOOKUP[clean.charCodeAt(i + 3)] : 0;

    bytes[p++] = (e0 << 2) | (e1 >> 4);
    if (i + 2 < len && p < outLen) {
      bytes[p++] = ((e1 & 15) << 4) | (e2 >> 2);
    }
    if (i + 3 < len && p < outLen) {
      bytes[p++] = ((e2 & 3) << 6) | e3;
    }
  }

  return bytes;
}
