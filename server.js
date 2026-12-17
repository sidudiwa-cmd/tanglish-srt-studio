import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { prepareAudio } from './src/audio.js';
import { transcribeAudio } from './src/providers.js';
import { buildCuesFromWords, serializeSrt } from './src/srt.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3456);
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TMP_DIR = path.join(__dirname, 'tmp');

await fs.mkdir(UPLOAD_DIR, { recursive: true });
await fs.mkdir(TMP_DIR, { recursive: true });

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 500 * 1024 * 1024 },
});

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function resolveApiKey(provider, userKey) {
  const trimmed = String(userKey || '').trim();
  if (trimmed) return trimmed;
  switch (provider) {
    case 'sarvam':
      return process.env.SARVAM_API_KEY || '';
    case 'elevenlabs':
      return process.env.ELEVENLABS_API_KEY || '';
    case 'groq':
      return process.env.GROQ_API_KEY || '';
    default:
      return '';
  }
}

function parseSrtOptions(raw = {}) {
  return {
    pauseThresholdMs: Math.max(80, Math.min(2000, Number(raw.pauseThresholdMs ?? 280))),
    maxWordsPerCue: Math.max(1, Math.min(16, Number(raw.maxWordsPerCue ?? 4))),
    maxCharsPerLine: Math.max(12, Math.min(60, Number(raw.maxCharsPerLine ?? 32))),
    maxLines: Number(raw.maxLines) === 1 ? 1 : 2,
    maxCueDurationSec: Math.max(0.8, Math.min(8, Number(raw.maxCueDurationSec ?? 3.2))),
    minCueDurationMs: Math.max(60, Math.min(1000, Number(raw.minCueDurationMs ?? 180))),
    offsetMs: Math.max(-2000, Math.min(2000, Number(raw.offsetMs ?? 0))),
  };
}

app.get('/api/config', (_req, res) => {
  res.json({
    envKeysConfigured: {
      sarvam: Boolean(process.env.SARVAM_API_KEY),
      elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY),
      groq: Boolean(process.env.GROQ_API_KEY),
    },
  });
});

app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Please upload an audio or video file.' });
    return;
  }

  const jobId = crypto.randomUUID();
  const jobDir = path.join(TMP_DIR, jobId);
  await fs.mkdir(jobDir, { recursive: true });

  try {
    const provider = String(req.body.provider || 'sarvam');
    const mode = String(req.body.mode || 'translit');
    const languageCode = String(req.body.languageCode || 'ta-IN');
    const noiseFilter = req.body.noiseFilter !== 'false';
    const apiKey = resolveApiKey(provider, req.body.apiKey);

    if (!apiKey) {
      res.status(400).json({
        error: `API key is required for ${provider}. Paste it in the API Key field or set it in .env.`,
      });
      return;
    }

    const wavPath = path.join(jobDir, 'prepared.wav');
    const { durationSec } = await prepareAudio(req.file.path, wavPath, { noiseFilter });

    const sttResult = await transcribeAudio(wavPath, jobDir, {
      provider,
      apiKey,
      mode,
      languageCode,
      durationSec,
    });

    const srtOptions = parseSrtOptions(req.body);
    const cues = buildCuesFromWords(sttResult.words, srtOptions);
    const srt = serializeSrt(cues, { includeBom: true });

    res.json({
      provider: sttResult.provider,
      model: sttResult.model,
      chunkCount: sttResult.chunkCount,
      durationSec,
      transcript: sttResult.transcript,
      words: sttResult.words,
      cues,
      srt,
    });
  } catch (err) {
    console.error('[transcribe error]', err);
    res.status(500).json({ error: err.message || 'Transcription failed.' });
  } finally {
    await fs.rm(req.file.path, { force: true }).catch(() => {});
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.post('/api/rebuild-srt', (req, res) => {
  try {
    const { words = [], options = {} } = req.body || {};
    const srtOptions = parseSrtOptions(options);
    const cues = buildCuesFromWords(words, srtOptions);
    const srt = serializeSrt(cues, { includeBom: true });
    res.json({ cues, srt });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to rebuild SRT.' });
  }
});

app.post('/api/export-srt', (req, res) => {
  try {
    const { cues = [], filename = 'subtitles.srt', includeBom = true } = req.body || {};
    const safeName =
      String(filename)
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/\.srt$/i, '') + '.srt';
    const srt = serializeSrt(cues, { includeBom: Boolean(includeBom) });
    res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.send(srt);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to export SRT.' });
  }
});

export { app };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(PORT, () => {
    console.log(`Tanglish SRT Studio running at http://localhost:${PORT}`);
  });
}
