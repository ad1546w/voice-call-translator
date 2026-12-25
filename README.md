# LinguaCall — 实时双向翻译电话（云端后端 + 原生 iOS App）

一款**在 iPhone 上直接拨打对方真实手机号、实现实时双向 AI 语音同声传译**的完整工程：
- **对方无需安装任何软件**：就像接听普通电话一样接听；拨打海外号码时可绑定**你自己的真实手机号**作为来电显示（Twilio Verified Caller ID）。
- **原生 iOS 通话级音频体验**：内置自定义 Swift 原生模块（`AVAudioEngine` + `AVAudioSession (.voiceChat)` 硬件回声消除 + `CallKit` 锁屏保活 + 听筒/免提/蓝牙耳机切换 + 通讯录直接选号）。
- **无需 Mac 电脑也能打包 iOS App**：已内置 GitHub Actions `macos-15` 云端自动编译流水线，一键生成 `.ipa` 并可在 Windows 上安装到你的 iPhone。

---

## 目录结构

```text
voice-call-translator/
├── src/                               # Node.js + TypeScript 双向音频桥接后端（Twilio + OpenAI Realtime / Gemini Live）
├── public/                            # 浏览器版 PWA（可随时作为网页端测试）
├── mobile/                            # React Native (Expo) 原生 iOS/Android App
│   ├── App.tsx                        # 主入口
│   ├── src/                           # 拨号盘、通讯录选号、实时双语字幕、设置弹窗、通话状态机
│   └── modules/lingua-audio/ios/      # Swift 原生模块：AVAudioEngine 硬件回声消除 + 16k录/24k播 + CallKit 锁屏保活
├── .github/workflows/build-ios.yml    # GitHub Actions macOS 云端自动打 .ipa 流水线
└── tests/                             # 音频编解码与协议单元测试
```

---

## 第一部分：启动云端后端服务

### 1. 配置 `.env`

```powershell
cp .env.example .env
```

填入至少一个 AI 实时语音 Key（OpenAI 或 Gemini），拨打真实电话时再填入 Twilio 凭据：

```env
PORT=3000
PUBLIC_HOST=your-domain.trycloudflare.com
APP_ACCESS_TOKEN=设置一个只有你自己知道的密码

AI_PROVIDER=openai
OPENAI_API_KEY=sk-...
# 或 GEMINI_API_KEY=AIza...

TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_PHONE_NUMBER=+14155551234
# 可选：在 Twilio Verified Caller IDs 验证你自己的个人手机号，呼出时优先显示它
TWILIO_VERIFIED_CALLER_ID=
```

### 2. 编译并运行后端

```powershell
npm install
npm run build
npm start
```

本地测试公网映射（二选一）：
```powershell
cloudflared tunnel --url http://localhost:3000
# 或 ngrok http 3000
```

将生成的公网域名（不含 `https://`）填入 `.env` 的 `PUBLIC_HOST` 并重启 `npm start`。

---

## 第二部分：无 Mac 云端打包 iOS `.ipa` 并安装到 iPhone

本仓库自带 [.github/workflows/build-ios.yml](.github/workflows/build-ios.yml)，利用 GitHub 免费的 macOS 云端构建机自动生成 Xcode 工程并打出 `.ipa`：

### 步骤 1：将项目推送到你的 GitHub 仓库
（如果是免费账号，公开或私有仓库均可；私有仓库每月有免费额度，公开仓库免费无限构建。）

### 步骤 2：在 GitHub 网页触发云端编译
1. 打开你的 GitHub 仓库 → 点击顶部 **Actions** 标签；
2. 左侧选择 **Build iOS IPA (No Mac Required)**；
3. 点击右侧 **Run workflow**（可按需修改 `bundle_id`，如 `com.yourname.linguacall`）；
4. 等待约 5–8 分钟构建完成，在页面最下方 **Artifacts** 区域下载 `LinguaCall-iOS-IPA`（解压后得到 `LinguaCall-unsigned.ipa`）。

### 步骤 3：在 Windows 上安装 `.ipa` 到你的 iPhone（两种方式）

- **方式 A：免费个人自签安装（无需 99 美元苹果开发者账号）**
  1. 在 Windows 上安装免费的 [Sideloadly](https://sideloadly.io/)（或 AltStore）。
  2. 用数据线连接 iPhone 到电脑，打开 Sideloadly，把 `LinguaCall-unsigned.ipa` 拖进去。
  3. 登录你的普通 Apple ID，点击 **Start** 即可自动签名并安装到 iPhone。
  4. 在 iPhone 上打开：**设置 → 通用 → VPN 与设备管理** → 信任你的 Apple ID 证书即可打开使用（免费个人证书需每 7 天续签一次）。

- **方式 B：正式签名 / TestFlight / App Store（有 99 美元 Apple Developer 账号）**
  1. 在 `mobile/` 目录安装 Expo EAS CLI：`npm install -g eas-cli`
  2. 执行 `eas login` 与 `eas build --platform ios --profile production`
  3. EAS 会自动托管苹果证书并在云端 macOS 编译签名，直接推送到你的 TestFlight。

---

## 第三部分：在 iPhone 上使用

1. 打开 **LinguaCall** App → 点右上角 **⚙️ 设置**：
   - 填入你的后端公网 HTTPS 地址（如 `https://xxx.trycloudflare.com`）；
   - 填入 `APP_ACCESS_TOKEN`（若后端设置了）；
   - 点 **「测试连接并拉取已验证号码」**，可点选你在 Twilio 验证过的个人手机号作为外显号码。
2. 回到拨号盘：
   - 点左侧 **👤** 图标可直接选 iPhone 通讯录联系人；
   - 选好双方语言（如「我说中文 ⇄ 对方说英语」）；
   - 点击 **「发起实时翻译通话」**，iOS 会拉起原生 CallKit 通话通道（锁屏不中断），通话中可随时切换 **听筒 / 免提 / 静音** 并查看实时双语字幕。

---

## 开发与校验命令

```powershell
# 后端编译与单元测试
npm run build
npm test

# 移动端 TypeScript 严格类型检查
cd mobile
npm run typecheck
```
