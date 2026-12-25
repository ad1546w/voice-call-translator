import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectOutboundProxy } from './detect-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const proxy = detectOutboundProxy();

const env = { ...process.env };
if (proxy) {
  env.HTTP_PROXY = proxy;
  env.HTTPS_PROXY = proxy;
  env.OUTBOUND_PROXY = proxy;
  env.NODE_USE_ENV_PROXY = '1';
  console.log(`[Server] Using outbound proxy for AI & Twilio: ${proxy}`);
}

const child = spawn(process.execPath, [path.join(rootDir, 'dist', 'server.js')], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
