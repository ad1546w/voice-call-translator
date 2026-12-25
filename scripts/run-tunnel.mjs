import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const envFile = path.join(rootDir, '.env');
const port = process.env.PORT || '3000';

function updatePublicHostInEnv(host) {
  if (!fs.existsSync(envFile)) return false;
  const content = fs.readFileSync(envFile, 'utf8');
  if (/^PUBLIC_HOST=/m.test(content)) {
    const updated = content.replace(/^PUBLIC_HOST=.*$/m, `PUBLIC_HOST=${host}`);
    fs.writeFileSync(envFile, updated, 'utf8');
  } else {
    const sep = content.endsWith('\n') || content.length === 0 ? '' : '\n';
    fs.writeFileSync(envFile, `${content}${sep}PUBLIC_HOST=${host}\n`, 'utf8');
  }
  return true;
}

console.log(`[Tunnel] Connecting to localhost.run -> http://localhost:${port} ...`);

const child = spawn(
  'ssh',
  [
    '-T',
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ExitOnForwardFailure=yes',
    '-R',
    `80:localhost:${port}`,
    'nokey@localhost.run',
  ],
  {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);

let announced = false;

child.stdout.on('data', (chunk) => {
  const text = chunk.toString('utf8');
  const match = /https:\/\/([a-z0-9.-]+\.(?:lhr\.life|localhost\.run))/i.exec(text);
  if (match && !announced) {
    announced = true;
    const fullUrl = match[0];
    const host = match[1];
    const updated = updatePublicHostInEnv(host);

    console.log('\n============================================================');
    console.log('  公网 HTTPS 隧道已打通！(保持此窗口不要关闭)');
    console.log(`  iPhone App 后端服务器地址: ${fullUrl}`);
    console.log(`  PUBLIC_HOST 域名        : ${host}`);
    if (updated) {
      console.log('  已自动写入 .env 的 PUBLIC_HOST，现在请在新窗口运行 npm start');
    } else {
      console.log('  提示: 未检测到 .env 文件，请先复制 .env.example 为 .env');
    }
    console.log('============================================================\n');
  }
});

child.stderr.on('data', (chunk) => {
  const text = chunk.toString('utf8').trim();
  if (
    text &&
    !text.includes('Pseudo-terminal') &&
    !text.includes('Warning: Permanently added') &&
    !text.includes('Welcome to localhost.run') &&
    !text.includes('admin.localhost.run') &&
    !text.includes('custom-domains') &&
    !/^=+$/.test(text)
  ) {
    console.error(`[Tunnel] ${text}`);
  }
});

child.on('exit', (code) => {
  console.log(`[Tunnel] 隧道已退出 (code=${code ?? 0})，可重新运行 npm run tunnel`);
  process.exit(code ?? 0);
});
