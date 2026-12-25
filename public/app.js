const OUTPUT_SAMPLE_RATE = 24000;
const CLONED_VOICE_KEY = 'linguacall_cloned_voice_id';
const CLONED_VOICE_NAME_KEY = 'linguacall_cloned_voice_name';

const els = {
  statusPills: document.getElementById('statusPills'),
  settingsPanel: document.getElementById('settingsPanel'),
  modeCopilotBtn: document.getElementById('modeCopilotBtn'),
  modeDemoBtn: document.getElementById('modeDemoBtn'),
  modePhoneBtn: document.getElementById('modePhoneBtn'),
  myLangSelect: document.getElementById('myLangSelect'),
  remoteLangSelect: document.getElementById('remoteLangSelect'),
  swapLangBtn: document.getElementById('swapLangBtn'),
  providerSelect: document.getElementById('providerSelect'),
  tokenRow: document.getElementById('tokenRow'),
  accessTokenInput: document.getElementById('accessTokenInput'),
  noticeBanner: document.getElementById('noticeBanner'),
  dialerPanel: document.getElementById('dialerPanel'),
  copilotInfoBlock: document.getElementById('copilotInfoBlock'),
  voiceCloneStatus: document.getElementById('voiceCloneStatus'),
  voiceCloneHint: document.getElementById('voiceCloneHint'),
  recordVoiceBtn: document.getElementById('recordVoiceBtn'),
  clearVoiceBtn: document.getElementById('clearVoiceBtn'),
  phoneInputBlock: document.getElementById('phoneInputBlock'),
  demoInfoBlock: document.getElementById('demoInfoBlock'),
  phoneInput: document.getElementById('phoneInput'),
  backspaceBtn: document.getElementById('backspaceBtn'),
  keypad: document.getElementById('keypad'),
  startCallBtn: document.getElementById('startCallBtn'),
  startCallIcon: document.getElementById('startCallIcon'),
  startCallLabel: document.getElementById('startCallLabel'),
  inCallPanel: document.getElementById('inCallPanel'),
  inCallTarget: document.getElementById('inCallTarget'),
  callStateDot: document.getElementById('callStateDot'),
  inCallStatusText: document.getElementById('inCallStatusText'),
  callTimer: document.getElementById('callTimer'),
  transcriptFeed: document.getElementById('transcriptFeed'),
  transcriptEmpty: document.getElementById('transcriptEmpty'),
  copilotBar: document.getElementById('copilotBar'),
  copilotInsight: document.getElementById('copilotInsight'),
  insightSummary: document.getElementById('insightSummary'),
  insightWarning: document.getElementById('insightWarning'),
  replyChips: document.getElementById('replyChips'),
  speakStatus: document.getElementById('speakStatus'),
  pttBtn: document.getElementById('pttBtn'),
  typeSpeakInput: document.getElementById('typeSpeakInput'),
  typeSpeakBtn: document.getElementById('typeSpeakBtn'),
  micMeterFill: document.getElementById('micMeterFill'),
  muteBtn: document.getElementById('muteBtn'),
  muteIcon: document.getElementById('muteIcon'),
  muteLabel: document.getElementById('muteLabel'),
  hangupBtn: document.getElementById('hangupBtn'),
};

const state = {
  mode: 'copilot',
  config: null,
  activeCallId: null,
  ws: null,
  mediaStream: null,
  audioCtx: null,
  workletNode: null,
  isMuted: false,
  timerHandle: null,
  callStartedAt: 0,
  nextPlayTime: 0,
  playingSources: [],
  liveBubbles: new Map(),
  // Voice cloning & Push-To-Talk state
  clonedVoiceId: localStorage.getItem(CLONED_VOICE_KEY) || '',
  clonedVoiceName: localStorage.getItem(CLONED_VOICE_NAME_KEY) || '',
  isRecordingClone: false,
  cloneRecorder: null,
  cloneTimer: null,
  pttRecorder: null,
  pttChunks: [],
  isPttActive: false,
  isSpeakingOut: false,
  currentSpeakAudio: null,
};

function getAccessToken() {
  return els.accessTokenInput ? els.accessTokenInput.value.trim() : '';
}

function buildAuthHeaders(extra = {}) {
  const token = getAccessToken();
  if (token) localStorage.setItem('linguacall_token', token);
  return token ? { ...extra, 'X-Access-Token': token } : { ...extra };
}

function showNotice(message, isError = false) {
  if (!message) {
    els.noticeBanner.classList.add('hidden');
    els.noticeBanner.textContent = '';
    return;
  }
  els.noticeBanner.textContent = message;
  els.noticeBanner.classList.toggle('error', isError);
  els.noticeBanner.classList.remove('hidden');
}

function pickSupportedRecorderMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const m of candidates) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function updateVoiceCloneUI() {
  const effectiveVoiceId =
    state.clonedVoiceId || state.config?.defaultClonedVoiceId || '';
  const cloneReady = Boolean(state.config?.voiceCloneReady);
  const providerLabel =
    state.config?.voiceCloneProvider === 'fishaudio'
      ? 'Fish Audio'
      : state.config?.voiceCloneProvider === 'elevenlabs'
        ? 'ElevenLabs'
        : '';

  if (effectiveVoiceId && cloneReady) {
    els.voiceCloneStatus.textContent = `✅ 已启用你的专属克隆音色 · ${providerLabel} (${state.clonedVoiceName || effectiveVoiceId.slice(0, 8)})`;
    els.voiceCloneStatus.classList.add('ready');
    els.clearVoiceBtn.classList.remove('hidden');
    els.voiceCloneHint.textContent =
      '点击「替我说」或按住说中文时，将直接用你自己的真实声音说地道外语。';
  } else if (cloneReady) {
    els.voiceCloneStatus.textContent = `${providerLabel} 声音克隆已就绪，请录制 20 秒声音`;
    els.voiceCloneStatus.classList.remove('ready');
    els.clearVoiceBtn.classList.add('hidden');
    els.voiceCloneHint.textContent =
      '在安静环境中自然朗读上方示例 15-25 秒，即可免费克隆出你的跨语种声纹。';
  } else {
    els.voiceCloneStatus.textContent = '当前使用 Vertex AI 默认声线（未配置 FISH_AUDIO_API_KEY）';
    els.voiceCloneStatus.classList.remove('ready');
    els.clearVoiceBtn.classList.add('hidden');
    els.voiceCloneHint.textContent =
      '现在即可直接使用「旁听字幕 + 替我说」；在 Render 添加免费注册的 FISH_AUDIO_API_KEY 后即可开启 20 秒克隆你自己的声音！';
  }
}

function updateModeUI() {
  const isCopilot = state.mode === 'copilot';
  const isDemo = state.mode === 'demo';
  const isPhone = state.mode === 'phone';

  els.modeCopilotBtn.classList.toggle('active', isCopilot);
  els.modeDemoBtn.classList.toggle('active', isDemo);
  els.modePhoneBtn.classList.toggle('active', isPhone);

  els.copilotInfoBlock.classList.toggle('hidden', !isCopilot);
  els.demoInfoBlock.classList.toggle('hidden', !isDemo);
  els.phoneInputBlock.classList.toggle('hidden', !isPhone);

  if (isCopilot) {
    els.startCallIcon.textContent = '🎧';
    els.startCallLabel.textContent = '开始旁听 + 替我说';
  } else if (isDemo) {
    els.startCallIcon.textContent = '🎙️';
    els.startCallLabel.textContent = '开始实时同传测试';
  } else {
    els.startCallIcon.textContent = '📞';
    els.startCallLabel.textContent = '发起翻译通话';
  }

  if (state.config) {
    if (isPhone && !state.config.twilioReady) {
      if (!state.config.twilioCredentialsPresent) {
        showNotice(
          '当前尚未配置 Twilio 凭据。推荐先使用「🎧 旁听+替我说」模式（免 Twilio，直接配合你自己手机卡免提使用）。',
        );
      } else if (state.config.publicHostIsLocal) {
        showNotice(
          'Twilio 凭据已配置，但 PUBLIC_HOST 仍是本地地址。请部署到云端或设置公网域名后拨打真实电话。',
        );
      }
    } else if (!state.config.providers.openai && !state.config.providers.gemini) {
      showNotice(
        '尚未配置 GEMINI / VERTEX 或 OPENAI 密钥，请先检查服务器环境变量。',
        true,
      );
    } else {
      showNotice('');
    }
  }
}

async function loadServerConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    state.config = cfg;

    els.myLangSelect.innerHTML = '';
    els.remoteLangSelect.innerHTML = '';
    for (const lang of cfg.languages || []) {
      const opt1 = document.createElement('option');
      opt1.value = lang.code;
      opt1.textContent = lang.label;
      els.myLangSelect.appendChild(opt1);

      const opt2 = document.createElement('option');
      opt2.value = lang.code;
      opt2.textContent = lang.label;
      els.remoteLangSelect.appendChild(opt2);
    }
    els.myLangSelect.value = 'zh-CN';
    els.remoteLangSelect.value = 'en-US';
    els.providerSelect.value = cfg.providers.gemini ? 'gemini' : cfg.defaultProvider || 'openai';

    const pills = [];
    if (cfg.providers.gemini) {
      pills.push(
        `<span class="pill pill-ok">Gemini (${cfg.geminiBackend || 'ready'})</span>`,
      );
    }
    if (cfg.providers.openai) {
      pills.push('<span class="pill pill-ok">OpenAI 就绪</span>');
    }
    if (cfg.voiceCloneReady) {
      const label = cfg.voiceCloneProvider === 'fishaudio' ? 'Fish Audio 声纹' : '声纹克隆';
      pills.push(`<span class="pill pill-ok">${label}就绪</span>`);
    }
    if (cfg.twilioReady) {
      pills.push('<span class="pill pill-ok">Twilio 就绪</span>');
    }
    if (pills.length === 0) {
      pills.push('<span class="pill pill-warn">未配置密钥</span>');
    }
    els.statusPills.innerHTML = pills.join('');

    if (cfg.requiresAccessToken) {
      els.tokenRow.classList.remove('hidden');
      const savedTok = localStorage.getItem('linguacall_token') || '';
      if (savedTok) els.accessTokenInput.value = savedTok;
    }

    state.mode = cfg.twilioReady ? 'copilot' : 'copilot';
    updateVoiceCloneUI();
    updateModeUI();
  } catch (err) {
    showNotice(`无法连接后端服务: ${err.message}`, true);
  }
}

// ==========================================
// 20-Second Personal Voice Cloning Flow
// ==========================================
async function toggleRecordCloneVoice() {
  if (!state.config?.voiceCloneReady) {
    showNotice(
      '请先去 fish.audio 免费注册并复制 API Key，填到 Render 环境变量 FISH_AUDIO_API_KEY 里，保存重启后即可 20 秒克隆你自己的声音！',
      false,
    );
    return;
  }

  if (state.isRecordingClone && state.cloneRecorder) {
    state.cloneRecorder.stop();
    return;
  }

  try {
    // Capture clean, uncompressed studio-like voice without telephony DSP distortion
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const mimeType = pickSupportedRecorderMime();
    const chunks = [];
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192000 })
      : new MediaRecorder(stream);

    state.cloneRecorder = recorder;
    state.isRecordingClone = true;
    els.recordVoiceBtn.classList.add('recording');

    let remaining = 20;
    els.recordVoiceBtn.textContent = `⏹️ 正在录制你的声音 (${remaining}s，点击提前完成)`;
    state.cloneTimer = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(state.cloneTimer);
        if (recorder.state === 'recording') recorder.stop();
      } else {
        els.recordVoiceBtn.textContent = `⏹️ 正在录制你的声音 (${remaining}s，点击提前完成)`;
      }
    }, 1000);

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    recorder.onstop = async () => {
      clearInterval(state.cloneTimer);
      state.isRecordingClone = false;
      els.recordVoiceBtn.classList.remove('recording');
      for (const t of stream.getTracks()) t.stop();

      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      els.recordVoiceBtn.disabled = true;
      els.recordVoiceBtn.textContent = '🧬 正在提取声纹并克隆音色...';

      try {
        const audioBase64 = await blobToBase64(blob);
        const sampleScriptText =
          '你好，我正在录制我的声音样本，用来在国际通话中替我说流利的英文。今天天气很不错，希望一切沟通顺畅愉快。';
        const res = await fetch('/api/voice/clone', {
          method: 'POST',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            audioBase64,
            mimeType: blob.type || 'audio/webm',
            referenceText: sampleScriptText,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '声音克隆失败');

        state.clonedVoiceId = data.voiceId;
        state.clonedVoiceName = data.name;
        localStorage.setItem(CLONED_VOICE_KEY, data.voiceId);
        localStorage.setItem(CLONED_VOICE_NAME_KEY, data.name);
        updateVoiceCloneUI();
        showNotice('🎉 你的专属声音已克隆成功！开始旁听后点击「替我说」就会用你自己的声音回复！');
      } catch (err) {
        showNotice(err instanceof Error ? err.message : String(err), true);
      } finally {
        els.recordVoiceBtn.disabled = false;
        els.recordVoiceBtn.textContent = '🎙️ 重新录制 20 秒克隆我的声音';
      }
    };

    recorder.start();
  } catch (err) {
    showNotice(
      `无法开启麦克风录制声纹: ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}

// ==========================================
// Copilot "Speak For Me" (替我说) Execution
// ==========================================
function setListenPaused(paused) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'pause_listen', paused }));
  }
}

function setSpeakStatus(text) {
  if (!text) {
    els.speakStatus.classList.add('hidden');
    els.speakStatus.textContent = '';
    return;
  }
  els.speakStatus.textContent = text;
  els.speakStatus.classList.remove('hidden');
}

function appendSpokenBubble(
  originalText,
  translatedText,
  usedClonedVoice,
  engine,
  fallbackReason,
) {
  els.transcriptEmpty.classList.add('hidden');
  const bubble = document.createElement('div');
  bubble.className = 'bubble outbound';

  const tag = document.createElement('div');
  tag.className = 'bubble-tag';
  if (usedClonedVoice) {
    tag.textContent = `🧬 替我说（我的克隆音色 · ${engine}）`;
  } else {
    tag.textContent = `🔊 替我说（降级默认音色 · ${engine || 'fallback'}）`;
  }

  const main = document.createElement('div');
  main.className = 'bubble-main';
  main.textContent = translatedText;

  bubble.appendChild(tag);
  bubble.appendChild(main);

  if (originalText && originalText !== translatedText) {
    const sub = document.createElement('div');
    sub.className = 'bubble-sub';
    sub.textContent = originalText;
    bubble.appendChild(sub);
  }

  if (fallbackReason) {
    const warn = document.createElement('div');
    warn.className = 'bubble-sub';
    warn.style.color = '#fca5a5';
    warn.textContent = `⚠️ 克隆引擎未生效原因：${fallbackReason}`;
    bubble.appendChild(warn);
  }

  els.transcriptFeed.appendChild(bubble);
  els.transcriptFeed.scrollTop = els.transcriptFeed.scrollHeight;
}

async function playSynthesizedAudio(audioBase64, mimeType, fallbackText, targetLang) {
  if (state.currentSpeakAudio) {
    try {
      state.currentSpeakAudio.pause();
    } catch {}
    state.currentSpeakAudio = null;
  }

  if (audioBase64 && mimeType) {
    const byteStr = atob(audioBase64);
    const bytes = new Uint8Array(byteStr.length);
    for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);

    await new Promise((resolve) => {
      const audio = new Audio(url);
      state.currentSpeakAudio = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        state.currentSpeakAudio = null;
        resolve();
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        state.currentSpeakAudio = null;
        resolve();
      };
      audio.play().catch(() => resolve());
    });
    return;
  }

  // Graceful browser Web Speech API fallback
  if ('speechSynthesis' in window && fallbackText) {
    await new Promise((resolve) => {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(fallbackText);
      u.lang = targetLang || 'en-US';
      u.rate = 0.98;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      window.speechSynthesis.speak(u);
    });
  }
}

async function executeSpeakForMe(payload) {
  if (state.isSpeakingOut) return;
  state.isSpeakingOut = true;
  setListenPaused(true);
  setSpeakStatus('🧬 正在翻译并合成你的声音，马上大声外放...');

  try {
    const res = await fetch('/api/copilot/speak', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        ...payload,
        sourceLanguage: els.myLangSelect.value,
        targetLanguage: els.remoteLangSelect.value,
        voiceId: state.clonedVoiceId || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '替我说失败');

    appendSpokenBubble(
      data.originalText,
      data.translatedText,
      data.usedClonedVoice,
      data.engine,
      data.fallbackReason,
    );
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(
        JSON.stringify({
          type: 'copilot_spoken',
          originalText: data.originalText,
          translatedText: data.translatedText,
        }),
      );
    }

    setSpeakStatus(
      data.usedClonedVoice
        ? '🔊 正在用你的克隆声音大声回复对方...'
        : '🔊 正在替你大声外放英文回复...',
    );

    await playSynthesizedAudio(
      data.audioBase64,
      data.mimeType,
      data.translatedText,
      els.remoteLangSelect.value,
    );
  } catch (err) {
    setSpeakStatus(`❌ ${err instanceof Error ? err.message : String(err)}`);
    setTimeout(() => setSpeakStatus(''), 3500);
  } finally {
    // Wait 500ms tail so speakerphone echo fades before resuming remote listening
    setTimeout(() => {
      state.isSpeakingOut = false;
      setListenPaused(false);
      setSpeakStatus('');
    }, 500);
  }
}

function renderCopilotSuggestions(msg) {
  if (msg.intentSummary || msg.warning) {
    els.copilotInsight.classList.remove('hidden');
    els.insightSummary.textContent = msg.intentSummary
      ? `💡 对方意图：${msg.intentSummary}`
      : '';
    if (msg.warning) {
      els.insightWarning.textContent = `⚠️ 提醒：${msg.warning}`;
      els.insightWarning.classList.remove('hidden');
    } else {
      els.insightWarning.classList.add('hidden');
    }
  }

  els.replyChips.innerHTML = '';
  for (const r of msg.replies || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reply-chip';
    btn.innerHTML = `<div class="reply-chip-zh">🔊 ${escapeHtml(r.zh)}</div><div class="reply-chip-en">${escapeHtml(r.targetText)}</div>`;
    btn.addEventListener('click', () => {
      void executeSpeakForMe({
        text: r.targetText,
        originalText: r.zh,
        alreadyTranslated: true,
      });
    });
    els.replyChips.appendChild(btn);
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Push-to-Talk (按住说中文 → 松手替我说英文)
function startPushToTalk(e) {
  e.preventDefault();
  if (state.isPttActive || state.isSpeakingOut || !state.mediaStream) return;

  const mimeType = pickSupportedRecorderMime();
  try {
    state.isPttActive = true;
    state.pttChunks = [];
    setListenPaused(true);
    els.pttBtn.classList.add('active');
    els.pttBtn.textContent = '🔴 正在听你说中文... 松手立刻翻译并外放';

    const recorder = mimeType
      ? new MediaRecorder(state.mediaStream, { mimeType })
      : new MediaRecorder(state.mediaStream);
    state.pttRecorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.pttChunks.push(ev.data);
    };

    recorder.onstop = async () => {
      const blob = new Blob(state.pttChunks, {
        type: recorder.mimeType || mimeType || 'audio/webm',
      });
      state.pttChunks = [];
      if (blob.size < 400) {
        setListenPaused(false);
        return;
      }
      const audioBase64 = await blobToBase64(blob);
      await executeSpeakForMe({
        audioBase64,
        mimeType: blob.type || 'audio/webm',
      });
    };

    recorder.start();
  } catch (err) {
    state.isPttActive = false;
    setListenPaused(false);
    els.pttBtn.classList.remove('active');
    els.pttBtn.textContent = '🎙️ 按住说中文 → 松手替我说英文';
    setSpeakStatus(`录音启动失败: ${err.message}`);
  }
}

function stopPushToTalk(e) {
  if (e) e.preventDefault();
  if (!state.isPttActive) return;
  state.isPttActive = false;
  els.pttBtn.classList.remove('active');
  els.pttBtn.textContent = '🎙️ 按住说中文 → 松手替我说英文';
  if (state.pttRecorder && state.pttRecorder.state === 'recording') {
    state.pttRecorder.stop();
  } else {
    setListenPaused(false);
  }
}

// ==========================================
// Call Session & Realtime Audio Streaming
// ==========================================
function formatDuration(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function startTimer() {
  stopTimer();
  state.callStartedAt = Date.now();
  els.callTimer.textContent = '00:00';
  state.timerHandle = setInterval(() => {
    const elapsed = Math.floor((Date.now() - state.callStartedAt) / 1000);
    els.callTimer.textContent = formatDuration(elapsed);
  }, 1000);
}

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

function clearPlaybackQueue() {
  for (const src of state.playingSources) {
    try {
      src.stop();
    } catch {}
  }
  state.playingSources = [];
  if (state.audioCtx) {
    state.nextPlayTime = state.audioCtx.currentTime;
  }
}

function playPcm24kBuffer(arrayBuffer) {
  if (!state.audioCtx || arrayBuffer.byteLength < 2) return;
  if (state.audioCtx.state === 'suspended') {
    void state.audioCtx.resume();
  }

  const int16 = new Int16Array(arrayBuffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }

  const audioBuffer = state.audioCtx.createBuffer(
    1,
    float32.length,
    OUTPUT_SAMPLE_RATE,
  );
  audioBuffer.copyToChannel(float32, 0);

  const source = state.audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(state.audioCtx.destination);

  const now = state.audioCtx.currentTime;
  if (state.nextPlayTime < now) {
    state.nextPlayTime = now + 0.025;
  }

  source.start(state.nextPlayTime);
  state.nextPlayTime += audioBuffer.duration;
  state.playingSources.push(source);

  source.onended = () => {
    const idx = state.playingSources.indexOf(source);
    if (idx !== -1) state.playingSources.splice(idx, 1);
  };
}

function upsertTranscript(msg) {
  els.transcriptEmpty.classList.add('hidden');

  const key = `${msg.direction}:${msg.role}`;
  let bubble = state.liveBubbles.get(key);

  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = `bubble ${msg.direction}`;

    const tag = document.createElement('div');
    tag.className = 'bubble-tag';
    if (msg.direction === 'outbound') {
      tag.textContent = msg.role === 'original' ? '我（原声）' : '译文 → 对方听见';
    } else {
      tag.textContent = msg.role === 'original' ? '对方（原声）' : '实时中文翻译';
    }

    const body = document.createElement('div');
    body.className = msg.role === 'translated' ? 'bubble-main' : 'bubble-sub';

    bubble.appendChild(tag);
    bubble.appendChild(body);
    els.transcriptFeed.appendChild(bubble);
    state.liveBubbles.set(key, bubble);
  }

  const bodyEl = bubble.querySelector('.bubble-main, .bubble-sub');
  if (bodyEl) {
    bodyEl.textContent = msg.text;
  }

  if (msg.isFinal) {
    state.liveBubbles.delete(key);
  }

  els.transcriptFeed.scrollTop = els.transcriptFeed.scrollHeight;
}

async function setupBrowserAudio(ws) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error(
      '当前浏览器无法访问麦克风。手机访问时请务必通过 HTTPS（或 localhost）打开页面。',
    );
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  state.mediaStream = stream;

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  state.audioCtx = audioCtx;
  state.nextPlayTime = audioCtx.currentTime;

  if (!audioCtx.audioWorklet) {
    throw new Error('当前浏览器不支持 AudioWorklet，请使用新版 Chrome / Safari。');
  }

  await audioCtx.audioWorklet.addModule('/audio-processor.js');

  const source = audioCtx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(audioCtx, 'pcm16-capture-processor');
  state.workletNode = worklet;

  worklet.port.onmessage = (event) => {
    const payload = event.data;
    if (payload.type === 'level') {
      const pct = state.isMuted ? 0 : Math.min(100, Math.round(payload.rms * 420));
      els.micMeterFill.style.width = `${pct}%`;
      return;
    }
    if (
      payload.type === 'pcm' &&
      !state.isMuted &&
      !state.isPttActive &&
      !state.isSpeakingOut &&
      ws.readyState === WebSocket.OPEN
    ) {
      ws.send(payload.buffer);
    }
  };

  source.connect(worklet);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  worklet.connect(silentGain);
  silentGain.connect(audioCtx.destination);
}

function enterInCallView(targetLabel) {
  const isCopilot = state.mode === 'copilot';
  els.settingsPanel.classList.add('hidden');
  els.dialerPanel.classList.add('hidden');
  els.inCallPanel.classList.remove('hidden');
  els.copilotBar.classList.toggle('hidden', !isCopilot);
  els.copilotInsight.classList.add('hidden');
  els.replyChips.innerHTML = '';
  setSpeakStatus('');

  els.inCallTarget.textContent = targetLabel;
  els.inCallStatusText.textContent = '正在建立连接...';
  els.callStateDot.classList.remove('connected');
  els.transcriptFeed.innerHTML = '';
  els.transcriptFeed.appendChild(els.transcriptEmpty);
  els.transcriptEmpty.textContent = isCopilot
    ? '把主手机开免提放在旁边，对方说的话会实时翻译成中文并生成推荐回复...'
    : '接通后，双方实时双语字幕将在此滚动显示...';
  els.transcriptEmpty.classList.remove('hidden');
  state.liveBubbles.clear();
  state.isMuted = false;
  els.muteBtn.classList.remove('muted');
  els.muteLabel.textContent = isCopilot ? '暂停监听' : '静音';
  els.muteIcon.textContent = '🎤';
  startTimer();
}

function cleanupCallResources(statusNotice = '') {
  stopTimer();
  clearPlaybackQueue();

  if (state.currentSpeakAudio) {
    try {
      state.currentSpeakAudio.pause();
    } catch {}
    state.currentSpeakAudio = null;
  }

  if (state.ws) {
    try {
      state.ws.close();
    } catch {}
    state.ws = null;
  }

  if (state.workletNode) {
    try {
      state.workletNode.disconnect();
    } catch {}
    state.workletNode = null;
  }

  if (state.mediaStream) {
    for (const track of state.mediaStream.getTracks()) {
      track.stop();
    }
    state.mediaStream = null;
  }

  if (state.audioCtx) {
    void state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }

  state.activeCallId = null;
  state.isPttActive = false;
  state.isSpeakingOut = false;
  els.micMeterFill.style.width = '0%';
  els.inCallPanel.classList.add('hidden');
  els.settingsPanel.classList.remove('hidden');
  els.dialerPanel.classList.remove('hidden');
  els.startCallBtn.disabled = false;

  if (statusNotice) {
    showNotice(statusNotice, false);
  }
}

async function startCall() {
  showNotice('');
  const provider = els.providerSelect.value;
  const myLanguage = els.myLangSelect.value;
  const remoteLanguage = els.remoteLangSelect.value;
  const toPhoneNumber = els.phoneInput.value.trim();

  if (state.mode === 'phone' && !toPhoneNumber) {
    showNotice('请先输入对方的国际手机号（例如 +14155552671）', true);
    return;
  }

  els.startCallBtn.disabled = true;

  try {
    const accessToken = getAccessToken();
    const res = await fetch('/api/calls', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        mode: state.mode,
        provider,
        myLanguage,
        remoteLanguage,
        toPhoneNumber: state.mode === 'phone' ? toPhoneNumber : undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '发起通话失败');
    }

    state.activeCallId = data.callId;
    const targetText =
      state.mode === 'phone'
        ? toPhoneNumber
        : state.mode === 'copilot'
          ? `🎧 旁听助手 (${remoteLanguage} → ${myLanguage})`
          : `🎙️ 本地自测 (${myLanguage} → ${remoteLanguage})`;
    enterInCallView(targetText);

    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenQuery = accessToken ? `?token=${encodeURIComponent(accessToken)}` : '';
    const ws = new WebSocket(
      `${wsProto}//${location.host}/ws/client/${encodeURIComponent(data.callId)}${tokenQuery}`,
    );
    ws.binaryType = 'arraybuffer';
    state.ws = ws;

    ws.onopen = async () => {
      try {
        await setupBrowserAudio(ws);
      } catch (audioErr) {
        const msg = audioErr instanceof Error ? audioErr.message : String(audioErr);
        cleanupCallResources(msg);
      }
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        playPcm24kBuffer(event.data);
        return;
      }

      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'status') {
        els.inCallStatusText.textContent = msg.detail || msg.state;
        if (msg.state === 'connected') {
          els.callStateDot.classList.add('connected');
        } else if (msg.state === 'ended' || msg.state === 'error') {
          cleanupCallResources(msg.detail || '会话已结束');
        }
      } else if (msg.type === 'transcript') {
        upsertTranscript(msg);
      } else if (msg.type === 'copilot_suggestions') {
        renderCopilotSuggestions(msg);
      } else if (msg.type === 'clear_audio') {
        clearPlaybackQueue();
      } else if (msg.type === 'error') {
        els.inCallStatusText.textContent = `错误: ${msg.message}`;
      }
    };

    ws.onclose = () => {
      if (state.activeCallId) {
        cleanupCallResources('通话连接已断开');
      }
    };
  } catch (err) {
    els.startCallBtn.disabled = false;
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

async function hangupCall() {
  const callId = state.activeCallId;
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'hangup' }));
  }
  cleanupCallResources('已结束');
  if (callId) {
    void fetch(`/api/calls/${encodeURIComponent(callId)}/hangup`, {
      method: 'POST',
      headers: buildAuthHeaders(),
    }).catch(() => {});
  }
}

// Event bindings
els.modeCopilotBtn.addEventListener('click', () => {
  state.mode = 'copilot';
  updateModeUI();
});
els.modeDemoBtn.addEventListener('click', () => {
  state.mode = 'demo';
  updateModeUI();
});
els.modePhoneBtn.addEventListener('click', () => {
  state.mode = 'phone';
  updateModeUI();
});

els.swapLangBtn.addEventListener('click', () => {
  const tmp = els.myLangSelect.value;
  els.myLangSelect.value = els.remoteLangSelect.value;
  els.remoteLangSelect.value = tmp;
});

els.recordVoiceBtn.addEventListener('click', () => {
  void toggleRecordCloneVoice();
});

els.clearVoiceBtn.addEventListener('click', () => {
  state.clonedVoiceId = '';
  state.clonedVoiceName = '';
  localStorage.removeItem(CLONED_VOICE_KEY);
  localStorage.removeItem(CLONED_VOICE_NAME_KEY);
  updateVoiceCloneUI();
});

els.pttBtn.addEventListener('pointerdown', startPushToTalk);
els.pttBtn.addEventListener('pointerup', stopPushToTalk);
els.pttBtn.addEventListener('pointercancel', stopPushToTalk);
els.pttBtn.addEventListener('pointerleave', stopPushToTalk);

els.typeSpeakBtn.addEventListener('click', () => {
  const text = els.typeSpeakInput.value.trim();
  if (!text) return;
  els.typeSpeakInput.value = '';
  void executeSpeakForMe({ text, alreadyTranslated: false });
});

els.typeSpeakInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.typeSpeakBtn.click();
  }
});

els.keypad.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-key]');
  if (!btn) return;
  const key = btn.getAttribute('data-key');
  if (key === '0' && els.phoneInput.value === '') {
    els.phoneInput.value = '+';
  } else {
    els.phoneInput.value += key;
  }
});

els.backspaceBtn.addEventListener('click', () => {
  els.phoneInput.value = els.phoneInput.value.slice(0, -1);
});

els.startCallBtn.addEventListener('click', () => {
  void startCall();
});

els.hangupBtn.addEventListener('click', () => {
  void hangupCall();
});

els.muteBtn.addEventListener('click', () => {
  state.isMuted = !state.isMuted;
  els.muteBtn.classList.toggle('muted', state.isMuted);
  if (state.mode === 'copilot') {
    els.muteLabel.textContent = state.isMuted ? '已暂停监听' : '暂停监听';
  } else {
    els.muteLabel.textContent = state.isMuted ? '已静音' : '静音';
  }
  els.muteIcon.textContent = state.isMuted ? '🔇' : '🎤';
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'mute', muted: state.isMuted }));
  }
});

void loadServerConfig();
