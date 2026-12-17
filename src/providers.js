import fs from 'node:fs/promises';
import path from 'node:path';
import { buildChunkPlan, detectSilences, getAudioDurationSec, sliceAudioChunks } from './audio.js';

/**
 * Normalize raw word objects from different cloud STT providers into { text, start, end }.
 */
export function normalizeWords(rawWords = [], offsetSec = 0) {
  const normalized = [];

  for (const item of rawWords) {
    if (!item) continue;
    // ElevenLabs includes spacing tokens and audio events; keep spoken words only.
    if (item.type && item.type !== 'word') continue;

    const text = String(item.text ?? item.word ?? '').trim();
    if (!text) continue;

    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    normalized.push({
      text,
      start: Math.max(0, start + offsetSec),
      end: Math.max(start + offsetSec, end + offsetSec),
    });
  }

  return normalized;
}

/**
 * Fallback: if a provider returns segments without word timestamps,
 * distribute segment time proportionally by character length.
 */
function fallbackWordsFromSegments(segments = [], offsetSec = 0) {
  const words = [];
  for (const seg of segments) {
    const text = String(seg.text ?? '').trim();
    if (!text) continue;
    const segStart = Number(seg.start ?? 0) + offsetSec;
    const segEnd = Number(seg.end ?? segStart + 1) + offsetSec;
    const tokens = text.split(/\s+/).filter(Boolean);
    const totalChars = tokens.reduce((sum, t) => sum + t.length, 0) || 1;
    const span = Math.max(0.1, segEnd - segStart);

    let cursor = segStart;
    for (const token of tokens) {
      const share = (token.length / totalChars) * span;
      words.push({
        text: token,
        start: cursor,
        end: cursor + share,
      });
      cursor += share;
    }
  }
  return words;
}

async function readAudioBlob(filePath) {
  const buffer = await fs.readFile(filePath);
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Call Sarvam AI Saaras v4 REST API on a single <=30s audio chunk.
 */
async function callSarvamChunk(chunkPath, { apiKey, mode = 'translit', languageCode = 'ta-IN' }) {
  const form = new FormData();
  form.append('file', await readAudioBlob(chunkPath), path.basename(chunkPath));
  form.append('model', 'saaras:v4');
  form.append('mode', mode);
  form.append('language_code', languageCode);
  form.append('timestamp_granularity', 'word');

  const res = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: {
      'api-subscription-key': apiKey,
    },
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Sarvam AI error (${res.status}): ${errText}`);
  }

  return res.json();
}

/**
 * Transcribe full audio using Sarvam AI (auto-chunks at silence points <= 24s).
 */
async function transcribeWithSarvam(wavPath, tempDir, options) {
  const durationSec = options.durationSec || (await getAudioDurationSec(wavPath));
  const silences = durationSec > 24 ? await detectSilences(wavPath) : [];
  const plan = buildChunkPlan(durationSec, silences, { maxChunkSec: 24, targetChunkSec: 20 });
  const chunks = await sliceAudioChunks(wavPath, path.join(tempDir, 'chunks'), plan);

  const allWords = [];
  const transcripts = [];

  for (const chunk of chunks) {
    const data = await callSarvamChunk(chunk.filePath, options);
    if (data.transcript) transcripts.push(data.transcript.trim());

    const rawWords = data.words || data.timestamps?.words || [];
    if (rawWords.length > 0) {
      allWords.push(...normalizeWords(rawWords, chunk.startSec));
    } else if (Array.isArray(data.segments)) {
      allWords.push(...fallbackWordsFromSegments(data.segments, chunk.startSec));
    } else if (data.transcript) {
      allWords.push(
        ...fallbackWordsFromSegments(
          [{ text: data.transcript, start: 0, end: chunk.endSec - chunk.startSec }],
          chunk.startSec
        )
      );
    }
  }

  return {
    provider: 'sarvam',
    model: 'saaras:v4',
    chunkCount: chunks.length,
    transcript: transcripts.join(' ').trim(),
    words: allWords,
  };
}

/**
 * Transcribe audio using ElevenLabs Scribe v2 (supports long audio directly).
 */
async function transcribeWithElevenLabs(wavPath, _tempDir, { apiKey, languageCode = 'ta' }) {
  const form = new FormData();
  form.append('file', await readAudioBlob(wavPath), path.basename(wavPath));
  form.append('model_id', 'scribe_v2');
  form.append('timestamps_granularity', 'word');
  if (languageCode && languageCode !== 'auto' && languageCode !== 'unknown') {
    // ElevenLabs accepts ISO-639 codes like 'ta' or 'en'
    form.append('language_code', languageCode.split('-')[0]);
  }

  const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
    },
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ElevenLabs error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const words = normalizeWords(data.words || [], 0);

  return {
    provider: 'elevenlabs',
    model: 'scribe_v2',
    chunkCount: 1,
    transcript: String(data.text || '').trim(),
    words,
  };
}

/**
 * Call Groq Whisper REST API on one audio file (<25MB).
 */
async function callGroqChunk(chunkPath, { apiKey, languageCode = 'ta' }) {
  const form = new FormData();
  form.append('file', await readAudioBlob(chunkPath), path.basename(chunkPath));
  form.append('model', 'whisper-large-v3');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('timestamp_granularities[]', 'segment');
  form.append('prompt', 'Tanglish conversational speech mixing Tamil and English words.');
  if (languageCode && languageCode !== 'auto' && languageCode !== 'unknown') {
    form.append('language', languageCode.split('-')[0]);
  }

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq Whisper error (${res.status}): ${errText}`);
  }

  return res.json();
}

/**
 * Transcribe audio using Groq Whisper (chunks at silence points if > 600s to stay well below 25MB).
 */
async function transcribeWithGroq(wavPath, tempDir, options) {
  const durationSec = options.durationSec || (await getAudioDurationSec(wavPath));
  // 16kHz mono PCM WAV is ~1.92 MB/min -> 600s (~19.2 MB) safely below Groq's 25MB limit.
  const silences = durationSec > 540 ? await detectSilences(wavPath) : [];
  const plan = buildChunkPlan(durationSec, silences, { maxChunkSec: 540, targetChunkSec: 480 });
  const chunks =
    plan.length === 1
      ? [{ index: 0, startSec: 0, endSec: durationSec, filePath: wavPath }]
      : await sliceAudioChunks(wavPath, path.join(tempDir, 'chunks'), plan);

  const allWords = [];
  const transcripts = [];

  for (const chunk of chunks) {
    const data = await callGroqChunk(chunk.filePath, options);
    if (data.text) transcripts.push(data.text.trim());

    if (Array.isArray(data.words) && data.words.length > 0) {
      allWords.push(...normalizeWords(data.words, chunk.startSec));
    } else if (Array.isArray(data.segments)) {
      allWords.push(...fallbackWordsFromSegments(data.segments, chunk.startSec));
    }
  }

  return {
    provider: 'groq',
    model: 'whisper-large-v3',
    chunkCount: chunks.length,
    transcript: transcripts.join(' ').trim(),
    words: allWords,
  };
}

/**
 * Dispatch transcription to the selected cloud STT provider.
 */
export async function transcribeAudio(wavPath, tempDir, { provider, apiKey, mode, languageCode, durationSec }) {
  if (!apiKey) {
    throw new Error(`Missing API key for provider "${provider}".`);
  }

  switch (provider) {
    case 'sarvam':
      return transcribeWithSarvam(wavPath, tempDir, { apiKey, mode, languageCode, durationSec });
    case 'elevenlabs':
      return transcribeWithElevenLabs(wavPath, tempDir, { apiKey, languageCode, durationSec });
    case 'groq':
      return transcribeWithGroq(wavPath, tempDir, { apiKey, languageCode, durationSec });
    default:
      throw new Error(`Unsupported provider "${provider}".`);
  }
}
