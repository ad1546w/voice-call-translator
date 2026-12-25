const OUTPUT_SAMPLE_RATE = 24000;

const els = {
  statusPills: document.getElementById('statusPills'),
  settingsPanel: document.getElementById('settingsPanel'),
  modePhoneBtn: document.getElementById('modePhoneBtn'),
  modeDemoBtn: document.getElementById('modeDemoBtn'),
  myLangSelect: document.getElementById('myLangSelect'),
  remoteLangSelect: document.getElementById('remoteLangSelect'),
  swapLangBtn: document.getElementById('swapLangBtn'),
  providerSelect: document.getElementById('providerSelect'),
  tokenRow: document.getElementById('tokenRow'),
  accessTokenInput: document.getElementById('accessTokenInput'),
  noticeBanner: document.getElementById('noticeBanner'),
  dialerPanel: document.getElementById('dialerPanel'),
  phoneInputBlock: document.getElementById('phoneInputBlock'),
  demoInfoBlock: document.getElementById('demoInfoBlock'),
  phoneInput: document.getElementById('phoneInput'),
  backspaceBtn: document.getElementById('backspaceBtn'),
  keypad: document.getElementById('keypad'),
  startCallBtn: document.getElementById('startCallBtn'),
  startCallLabel: document.getElementById('startCallLabel'),
  inCallPanel: document.getElementById('inCallPanel'),
  inCallTarget: document.getElementById('inCallTarget'),
  callStateDot: document.getElementById('callStateDot'),
  inCallStatusText: document.getElementById('inCallStatusText'),
  callTimer: document.getElementById('callTimer'),
  transcriptFeed: document.getElementById('transcriptFeed'),
  transcriptEmpty: document.getElementById('transcriptEmpty'),
  micMeterFill: document.getElementById('micMeterFill'),
  muteBtn: document.getElementById('muteBtn'),
  muteIcon: document.getElementById('muteIcon'),
  muteLabel: document.getElementById('muteLabel'),
  hangupBtn: document.getElementById('hangupBtn'),
};

const state = {
  mode: 'phone',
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
  liveBubbles: new Map(), // key: `${direction}:${role}` -> DOM element
};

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

function updateModeUI() {
  const isPhone = state.mode === 'phone';
  els.modePhoneBtn.classList.toggle('active', isPhone);
  els.modeDemoBtn.classList.toggle('active', !isPhone);
  els.phoneInputBlock.classList.toggle('hidden', !isPhone);
  els.demoInfoBlock.classList.toggle('hidden', isPhone);
  els.startCallLabel.textContent = isPhone ? '发起翻译通话' : '开始实时同传测试';

  if (state.config) {
    if (isPhone && !state.config.twilioReady) {
      if (!state.config.twilioCredentialsPresent) {
        showNotice(
          '当前尚未在 .env 中配置 Twilio 凭据。你可以先切换到「本地自测」验证实时语音翻译效果。',
        );
      } else if (state.config.publicHostIsLocal) {
        showNotice(
          'Twilio 凭据已配置，但 PUBLIC_HOST 仍是本地地址。请使用 ngrok / cloudflared 映射公网 HTTPS 域名后拨打真实电话。',
        );
      }
    } else if (!state.config.providers.openai && !state.config.providers.gemini) {
      showNotice(
        '尚未配置 OPENAI_API_KEY 或 GEMINI_API_KEY，请复制 .env.example 为 .env 并填入至少一个密钥后重启服务。',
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

    // Populate language dropdowns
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
    els.providerSelect.value = cfg.defaultProvider || 'openai';

    // Render capability badges
    const pills = [];
    if (cfg.providers.openai) {
      pills.push('<span class="pill pill-ok">OpenAI 就绪</span>');
    }
    if (cfg.providers.gemini) {
      pills.push('<span class="pill pill-ok">Gemini 就绪</span>');
    }
    if (!cfg.providers.openai && !cfg.providers.gemini) {
      pills.push('<span class="pill pill-warn">未配置 AI Key</span>');
    }
    pills.push(
      cfg.twilioReady
        ? '<span class="pill pill-ok">Twilio 就绪</span>'
        : '<span class="pill pill-muted">Twilio 未就绪</span>',
    );
    els.statusPills.innerHTML = pills.join('');

    // Auto-select Demo mode if Twilio is not yet configured
    if (!cfg.twilioReady) {
      state.mode = 'demo';
    }
    if (cfg.requiresAccessToken) {
      els.tokenRow.classList.remove('hidden');
      const savedTok = localStorage.getItem('linguacall_token') || '';
      if (savedTok) els.accessTokenInput.value = savedTok;
    }
    updateModeUI();
  } catch (err) {
    showNotice(`无法连接后端服务: ${err.message}`, true);
  }
}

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
    } catch {
      // ignore already stopped source
    }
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
      tag.textContent = msg.role === 'original' ? '对方（原声）' : '译文 → 我听见';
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
    if (payload.type === 'pcm' && !state.isMuted && ws.readyState === WebSocket.OPEN) {
      ws.send(payload.buffer);
    }
  };

  source.connect(worklet);
  // Keep worklet graph active without looping raw mic back to speaker
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  worklet.connect(silentGain);
  silentGain.connect(audioCtx.destination);
}

function enterInCallView(targetLabel) {
  els.settingsPanel.classList.add('hidden');
  els.dialerPanel.classList.add('hidden');
  els.inCallPanel.classList.remove('hidden');
  els.inCallTarget.textContent = targetLabel;
  els.inCallStatusText.textContent = '正在建立连接...';
  els.callStateDot.classList.remove('connected');
  els.transcriptFeed.innerHTML = '';
  els.transcriptFeed.appendChild(els.transcriptEmpty);
  els.transcriptEmpty.classList.remove('hidden');
  state.liveBubbles.clear();
  state.isMuted = false;
  els.muteBtn.classList.remove('muted');
  els.muteLabel.textContent = '静音';
  els.muteIcon.textContent = '🎤';
  startTimer();
}

function cleanupCallResources(statusNotice = '') {
  stopTimer();
  clearPlaybackQueue();

  if (state.ws) {
    try {
      state.ws.close();
    } catch {
      // ignore
    }
    state.ws = null;
  }

  if (state.workletNode) {
    try {
      state.workletNode.disconnect();
    } catch {
      // ignore
    }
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
    const accessToken = els.accessTokenInput ? els.accessTokenInput.value.trim() : '';
    if (accessToken) {
      localStorage.setItem('linguacall_token', accessToken);
    }
    const headers = { 'Content-Type': 'application/json' };
    if (accessToken) {
      headers['X-Access-Token'] = accessToken;
    }
    const res = await fetch('/api/calls', {
      method: 'POST',
      headers,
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
        : `本地自测 (${myLanguage} → ${remoteLanguage})`;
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
          cleanupCallResources(msg.detail || '通话已结束');
        }
      } else if (msg.type === 'transcript') {
        upsertTranscript(msg);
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
  cleanupCallResources('通话已挂断');
  if (callId) {
    const accessToken = els.accessTokenInput ? els.accessTokenInput.value.trim() : '';
    const headers = accessToken ? { 'X-Access-Token': accessToken } : {};
    void fetch(`/api/calls/${encodeURIComponent(callId)}/hangup`, {
      method: 'POST',
      headers,
    }).catch(() => {});
  }
}

// Event bindings
els.modePhoneBtn.addEventListener('click', () => {
  state.mode = 'phone';
  updateModeUI();
});

els.modeDemoBtn.addEventListener('click', () => {
  state.mode = 'demo';
  updateModeUI();
});

els.swapLangBtn.addEventListener('click', () => {
  const tmp = els.myLangSelect.value;
  els.myLangSelect.value = els.remoteLangSelect.value;
  els.remoteLangSelect.value = tmp;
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

// Long-press 0 to insert "+"
let zeroPressTimer = null;
const zeroBtn = els.keypad.querySelector('button[data-key="0"]');
if (zeroBtn) {
  zeroBtn.addEventListener('pointerdown', () => {
    zeroPressTimer = setTimeout(() => {
      els.phoneInput.value += '+';
      zeroPressTimer = null;
    }, 450);
  });
  zeroBtn.addEventListener('pointerup', () => {
    if (zeroPressTimer) clearTimeout(zeroPressTimer);
  });
}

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
  els.muteLabel.textContent = state.isMuted ? '已静音' : '静音';
  els.muteIcon.textContent = state.isMuted ? '🔇' : '🎤';
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'mute', muted: state.isMuted }));
  }
});

void loadServerConfig();
