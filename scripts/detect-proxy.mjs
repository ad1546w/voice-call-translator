import { execSync } from 'node:child_process';

/**
 * Resolves outbound HTTP proxy URL:
 * 1) Explicit env vars (OUTBOUND_PROXY / HTTPS_PROXY / HTTP_PROXY)
 * 2) On Windows, falls back to the active Windows System Proxy from registry.
 */
export function detectOutboundProxy() {
  const fromEnv =
    process.env.OUTBOUND_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';
  if (fromEnv.trim()) {
    return normalizeProxyUrl(fromEnv.trim());
  }

  if (process.platform === 'win32') {
    try {
      const output = execSync(
        'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"',
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i.exec(output);
      const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(output);
      if (enableMatch && parseInt(enableMatch[1], 16) === 1 && serverMatch) {
        const raw = serverMatch[1].trim();
        // Handle formats like "127.0.0.1:7897" or "http=127.0.0.1:7897;https=127.0.0.1:7897"
        if (raw.includes('=')) {
          const httpsPart = raw
            .split(';')
            .find((p) => p.toLowerCase().startsWith('https='));
          const httpPart = raw
            .split(';')
            .find((p) => p.toLowerCase().startsWith('http='));
          const chosen = (httpsPart || httpPart || '').split('=')[1];
          if (chosen) return normalizeProxyUrl(chosen.trim());
        } else if (raw) {
          return normalizeProxyUrl(raw);
        }
      }
    } catch {
      // ignore registry read error
    }
  }

  return '';
}

function normalizeProxyUrl(raw) {
  if (/^[a-z]+:\/\//i.test(raw)) return raw;
  return `http://${raw}`;
}
