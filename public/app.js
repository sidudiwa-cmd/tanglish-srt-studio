const els = {
  dropZone: document.getElementById('dropZone'),
  audioInput: document.getElementById('audioInput'),
  fileNameLabel: document.getElementById('fileNameLabel'),
  providerSelect: document.getElementById('providerSelect'),
  sarvamModeWrap: document.getElementById('sarvamModeWrap'),
  modeSelect: document.getElementById('modeSelect'),
  languageSelect: document.getElementById('languageSelect'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  envKeyHint: document.getElementById('envKeyHint'),
  noiseFilterCheck: document.getElementById('noiseFilterCheck'),
  generateBtn: document.getElementById('generateBtn'),
  progressText: document.getElementById('progressText'),
  statusBadge: document.getElementById('statusBadge'),
  copySrtBtn: document.getElementById('copySrtBtn'),
  downloadSrtBtn: document.getElementById('downloadSrtBtn'),
  pauseRange: document.getElementById('pauseRange'),
  pauseVal: document.getElementById('pauseVal'),
  wordsRange: document.getElementById('wordsRange'),
  wordsVal: document.getElementById('wordsVal'),
  linesRange: document.getElementById('linesRange'),
  linesVal: document.getElementById('linesVal'),
  offsetRange: document.getElementById('offsetRange'),
  offsetVal: document.getElementById('offsetVal'),
  waveformCanvas: document.getElementById('waveformCanvas'),
  playheadLine: document.getElementById('playheadLine'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  timeDisplay: document.getElementById('timeDisplay'),
  audioPlayer: document.getElementById('audioPlayer'),
  liveCaptionPreview: document.getElementById('liveCaptionPreview'),
  cueStats: document.getElementById('cueStats'),
  editorView: document.getElementById('editorView'),
  rawSrtView: document.getElementById('rawSrtView'),
  tabEditor: document.getElementById('tabEditor'),
  tabRaw: document.getElementById('tabRaw'),
};

const state = {
  selectedFile: null,
  objectUrl: null,
  envKeysConfigured: {},
  words: [],
  cues: [],
  srt: '',
  peaks: [],
  durationSec: 0,
  rafId: null,
};

const PRESETS = {
  reels: { pauseThresholdMs: 220, maxWordsPerCue: 2, maxLines: 1 },
  youtube: { pauseThresholdMs: 280, maxWordsPerCue: 4, maxLines: 2 },
  podcast: { pauseThresholdMs: 360, maxWordsPerCue: 8, maxLines: 2 },
};

function setStatus(text, kind = 'idle') {
  els.statusBadge.textContent = text;
  els.statusBadge.className = `badge badge-${kind}`;
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function formatSrtClock(sec) {
  const safeMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(safeMs / 3_600_000);
  const m = Math.floor((safeMs % 3_600_000) / 60_000);
  const s = Math.floor((safeMs % 60_000) / 1000);
  const ms = safeMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function parseSrtClock(str) {
  const m = String(str).trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const ms = Number(m[4].padEnd(3, '0'));
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + ms / 1000;
}

function getCurrentSrtOptions() {
  return {
    pauseThresholdMs: Number(els.pauseRange.value),
    maxWordsPerCue: Number(els.wordsRange.value),
    maxLines: Number(els.linesRange.value),
    offsetMs: Number(els.offsetRange.value),
  };
}

function updateRangeLabels() {
  els.pauseVal.textContent = `${els.pauseRange.value} ms`;
  els.wordsVal.textContent = els.wordsRange.value;
  els.linesVal.textContent = els.linesRange.value;
  const offset = Number(els.offsetRange.value);
  els.offsetVal.textContent = `${offset > 0 ? '+' : ''}${offset} ms`;
}

function syncProviderUI() {
  const provider = els.providerSelect.value;
  els.sarvamModeWrap.classList.toggle('hidden', provider !== 'sarvam');
  const savedKey = localStorage.getItem(`srt_studio_key_${provider}`) || '';
  els.apiKeyInput.value = savedKey;
  els.envKeyHint.textContent = state.envKeysConfigured[provider] ? '✓ .env key available' : '';
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    state.envKeysConfigured = data.envKeysConfigured || {};
    syncProviderUI();
  } catch {
    syncProviderUI();
  }
}

async function drawWaveformFromFile(file) {
  const canvas = els.waveformCanvas;
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(400, Math.floor(rect.width * window.devicePixelRatio));
  canvas.height = Math.floor(86 * window.devicePixelRatio);

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  try {
    const arrayBuf = await file.arrayBuffer();
    const audioCtx = new AudioContext();
    const decoded = await audioCtx.decodeAudioData(arrayBuf);
    const channel = decoded.getChannelData(0);
    const bins = 220;
    const blockSize = Math.floor(channel.length / bins) || 1;
    const peaks = [];

    for (let i = 0; i < bins; i++) {
      let max = 0;
      const start = i * blockSize;
      for (let j = 0; j < blockSize && start + j < channel.length; j += 4) {
        const val = Math.abs(channel[start + j]);
        if (val > max) max = val;
      }
      peaks.push(max);
    }

    state.peaks = peaks;
    state.durationSec = decoded.duration;
    await audioCtx.close();
    renderWaveform();
  } catch {
    ctx.fillStyle = '#64748b';
    ctx.font = `${12 * window.devicePixelRatio}px sans-serif`;
    ctx.fillText('Waveform preview unavailable for this container (playback & SRT still work)', 16, 48);
  }
}

function renderWaveform() {
  const canvas = els.waveformCanvas;
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  if (state.peaks.length === 0) return;
  const barW = width / state.peaks.length;
  const midY = height / 2;

  for (let i = 0; i < state.peaks.length; i++) {
    const amp = Math.max(0.06, state.peaks[i]);
    const barH = amp * (height * 0.84);
    ctx.fillStyle = '#6366f1';
    ctx.fillRect(i * barW + 1, midY - barH / 2, Math.max(1, barW - 2), barH);
  }
}

function handleFileSelect(file) {
  if (!file) return;
  state.selectedFile = file;
  els.fileNameLabel.textContent = file.name;
  els.generateBtn.disabled = false;

  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(file);
  els.audioPlayer.src = state.objectUrl;
  els.playPauseBtn.disabled = false;
  els.playPauseBtn.textContent = '▶ Play';
  drawWaveformFromFile(file);
}

function renderCues() {
  els.editorView.innerHTML = '';
  els.rawSrtView.value = state.srt;

  const hasCues = state.cues.length > 0;
  els.copySrtBtn.disabled = !hasCues;
  els.downloadSrtBtn.disabled = !hasCues;
  els.cueStats.textContent = hasCues
    ? `${state.cues.length} subtitle cues • ${state.words.length} aligned words`
    : 'No cues yet';

  state.cues.forEach((cue, index) => {
    const row = document.createElement('div');
    row.className = 'cue-row';
    row.dataset.index = String(index);

    const num = document.createElement('span');
    num.className = 'cue-num';
    num.textContent = String(index + 1);

    const startInput = document.createElement('input');
    startInput.className = 'cue-time';
    startInput.value = formatSrtClock(cue.start);
    startInput.addEventListener('change', () => {
      const parsed = parseSrtClock(startInput.value);
      if (parsed !== null) {
        cue.start = parsed;
        syncRawSrtFromCues();
      } else {
        startInput.value = formatSrtClock(cue.start);
      }
    });

    const endInput = document.createElement('input');
    endInput.className = 'cue-time';
    endInput.value = formatSrtClock(cue.end);
    endInput.addEventListener('change', () => {
      const parsed = parseSrtClock(endInput.value);
      if (parsed !== null) {
        cue.end = Math.max(cue.start + 0.05, parsed);
        syncRawSrtFromCues();
      } else {
        endInput.value = formatSrtClock(cue.end);
      }
    });

    const textInput = document.createElement('textarea');
    textInput.className = 'cue-text-input';
    textInput.value = cue.text;
    textInput.rows = cue.text.includes('\n') ? 2 : 1;
    textInput.addEventListener('input', () => {
      cue.text = textInput.value;
      syncRawSrtFromCues();
    });

    const playBtn = document.createElement('button');
    playBtn.className = 'cue-play-btn';
    playBtn.type = 'button';
    playBtn.title = 'Jump to this cue';
    playBtn.textContent = '▶';
    playBtn.addEventListener('click', () => {
      els.audioPlayer.currentTime = Math.max(0, cue.start);
      els.audioPlayer.play();
      els.playPauseBtn.textContent = '⏸ Pause';
      startPlaybackLoop();
    });

    row.append(num, startInput, endInput, textInput, playBtn);
    els.editorView.appendChild(row);
  });
}

function syncRawSrtFromCues() {
  state.srt = state.cues
    .map((cue, idx) => `${idx + 1}\r\n${formatSrtClock(cue.start)} --> ${formatSrtClock(cue.end)}\r\n${cue.text.trim()}`)
    .join('\r\n\r\n') + (state.cues.length ? '\r\n' : '');
  els.rawSrtView.value = state.srt;
}

async function rebuildFromCachedWords() {
  if (state.words.length === 0) return;
  try {
    const res = await fetch('/api/rebuild-srt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        words: state.words,
        options: getCurrentSrtOptions(),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    state.cues = data.cues;
    state.srt = data.srt;
    renderCues();
  } catch (err) {
    console.error(err);
  }
}

async function generateSubtitles() {
  if (!state.selectedFile) return;

  const provider = els.providerSelect.value;
  const apiKey = els.apiKeyInput.value.trim();
  if (apiKey) {
    localStorage.setItem(`srt_studio_key_${provider}`, apiKey);
  }

  els.generateBtn.disabled = true;
  setStatus('Processing…', 'working');
  els.progressText.textContent = 'Cleaning mic noise, aligning pauses & calling cloud STT…';

  try {
    const form = new FormData();
    form.append('audio', state.selectedFile);
    form.append('provider', provider);
    form.append('mode', els.modeSelect.value);
    form.append('languageCode', els.languageSelect.value);
    form.append('noiseFilter', String(els.noiseFilterCheck.checked));
    form.append('apiKey', apiKey);

    const opts = getCurrentSrtOptions();
    Object.entries(opts).forEach(([k, v]) => form.append(k, String(v)));

    const res = await fetch('/api/transcribe', { method: 'POST', body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Transcription failed');

    state.words = data.words || [];
    state.cues = data.cues || [];
    state.srt = data.srt || '';
    if (data.durationSec) state.durationSec = data.durationSec;

    renderCues();
    setStatus(`Ready (${data.model})`, 'ready');
    els.progressText.textContent = `Aligned ${state.words.length} words across ${data.chunkCount} chunk(s).`;
  } catch (err) {
    setStatus('Error', 'error');
    els.progressText.textContent = err.message;
  } finally {
    els.generateBtn.disabled = false;
  }
}

function updateLivePlayback() {
  const player = els.audioPlayer;
  const total = player.duration || state.durationSec || 0;
  const now = player.currentTime || 0;

  els.timeDisplay.textContent = `${formatClock(now)} / ${formatClock(total)}`;
  const pct = total > 0 ? Math.min(100, (now / total) * 100) : 0;
  els.playheadLine.style.left = `${pct}%`;

  const activeIdx = state.cues.findIndex((c) => now >= c.start && now <= c.end);
  els.liveCaptionPreview.textContent = activeIdx >= 0 ? state.cues[activeIdx].text : '';

  const rows = els.editorView.querySelectorAll('.cue-row');
  rows.forEach((row, idx) => row.classList.toggle('active', idx === activeIdx));

  if (!player.paused && !player.ended) {
    state.rafId = requestAnimationFrame(updateLivePlayback);
  }
}

function startPlaybackLoop() {
  if (state.rafId) cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(updateLivePlayback);
}

// Event Wiring
els.audioInput.addEventListener('change', (e) => handleFileSelect(e.target.files?.[0]));

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});
els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('dragover'));
els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  handleFileSelect(e.dataTransfer?.files?.[0]);
});

els.providerSelect.addEventListener('change', syncProviderUI);
els.apiKeyInput.addEventListener('change', () => {
  const provider = els.providerSelect.value;
  localStorage.setItem(`srt_studio_key_${provider}`, els.apiKeyInput.value.trim());
});

els.generateBtn.addEventListener('click', generateSubtitles);

[els.pauseRange, els.wordsRange, els.linesRange, els.offsetRange].forEach((input) => {
  input.addEventListener('input', () => {
    updateRangeLabels();
    rebuildFromCachedWords();
  });
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    const p = PRESETS[chip.dataset.preset];
    if (!p) return;
    els.pauseRange.value = String(p.pauseThresholdMs);
    els.wordsRange.value = String(p.maxWordsPerCue);
    els.linesRange.value = String(p.maxLines);
    updateRangeLabels();
    rebuildFromCachedWords();
  });
});

els.playPauseBtn.addEventListener('click', () => {
  if (els.audioPlayer.paused) {
    els.audioPlayer.play();
    els.playPauseBtn.textContent = '⏸ Pause';
    startPlaybackLoop();
  } else {
    els.audioPlayer.pause();
    els.playPauseBtn.textContent = '▶ Play';
  }
});

els.audioPlayer.addEventListener('ended', () => {
  els.playPauseBtn.textContent = '▶ Play';
});

els.waveformCanvas.addEventListener('click', (e) => {
  const total = els.audioPlayer.duration || state.durationSec;
  if (!total) return;
  const rect = els.waveformCanvas.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  els.audioPlayer.currentTime = ratio * total;
  updateLivePlayback();
});

els.tabEditor.addEventListener('click', () => {
  els.tabEditor.classList.add('active');
  els.tabRaw.classList.remove('active');
  els.editorView.classList.remove('hidden');
  els.rawSrtView.classList.add('hidden');
});

els.tabRaw.addEventListener('click', () => {
  els.tabRaw.classList.add('active');
  els.tabEditor.classList.remove('active');
  els.rawSrtView.classList.remove('hidden');
  els.editorView.classList.add('hidden');
});

els.copySrtBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(state.srt);
  els.copySrtBtn.textContent = 'Copied!';
  setTimeout(() => {
    els.copySrtBtn.textContent = 'Copy SRT';
  }, 1500);
});

els.downloadSrtBtn.addEventListener('click', async () => {
  const baseName = state.selectedFile ? state.selectedFile.name.replace(/\.[^.]+$/, '') : 'subtitles';
  const res = await fetch('/api/export-srt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cues: state.cues,
      filename: `${baseName}.srt`,
      includeBom: true,
    }),
  });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}.srt`;
  a.click();
  URL.revokeObjectURL(url);
});

updateRangeLabels();
loadConfig();
