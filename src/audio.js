import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

/**
 * Run ffmpeg with given arguments and capture stdout/stderr.
 */
export function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('ffmpeg-static binary path could not be resolved.'));
      return;
    }

    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    let stdout = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-800)}`));
      }
    });
  });
}

/**
 * Parse FFmpeg "Duration: HH:MM:SS.xx" string into seconds.
 */
export function parseDurationFromStderr(stderr) {
  const match = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) return 0;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Convert uploaded media (audio or video) into 16kHz mono PCM WAV.
 * Applies timeline-preserving vocal cleanup when noiseFilter is enabled
 * so live mic shoot noise is reduced without shifting timestamps.
 */
export async function prepareAudio(inputPath, outputWavPath, { noiseFilter = true } = {}) {
  const filters = [];
  if (noiseFilter) {
    // High-pass removes mic handling rumble & wind; low-pass cuts high hiss;
    // afftdn reduces steady room/ambient noise; acompressor boosts soft Tanglish syllables.
    filters.push('highpass=f=85', 'lowpass=f=8000', 'afftdn=nf=-25', 'acompressor=threshold=-20dB:ratio=3:attack=5:release=50');
  }

  const args = ['-y', '-i', inputPath, '-vn', '-ar', '16000', '-ac', '1'];
  if (filters.length > 0) {
    args.push('-af', filters.join(','));
  }
  args.push('-c:a', 'pcm_s16le', outputWavPath);

  const { stderr } = await runFfmpeg(args);
  const durationSec = parseDurationFromStderr(stderr);
  return { wavPath: outputWavPath, durationSec };
}

/**
 * Probe exact duration of a WAV file in seconds.
 */
export async function getAudioDurationSec(filePath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-i', filePath], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', reject);
    proc.on('close', () => {
      resolve(parseDurationFromStderr(stderr));
    });
  });
}

/**
 * Detect silence intervals in the prepared WAV file for clean chunk splitting.
 */
export async function detectSilences(wavPath, { noiseDb = -32, minSilenceDur = 0.25 } = {}) {
  const { stderr } = await runFfmpeg([
    '-i',
    wavPath,
    '-af',
    `silencedetect=noise=${noiseDb}dB:d=${minSilenceDur}`,
    '-f',
    'null',
    '-',
  ]);

  const silences = [];
  let pendingStart = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*([\d.]+)/);
    if (startMatch) {
      pendingStart = Number(startMatch[1]);
      continue;
    }
    const endMatch = line.match(/silence_end:\s*([\d.]+)/);
    if (endMatch && pendingStart !== null) {
      const end = Number(endMatch[1]);
      silences.push({
        start: pendingStart,
        end,
        mid: (pendingStart + end) / 2,
      });
      pendingStart = null;
    }
  }

  return silences;
}

/**
 * Build a continuous chunk plan covering [0, durationSec] where splits happen
 * inside silence midpoints whenever possible (prevents cutting words in half).
 */
export function buildChunkPlan(durationSec, silences = [], { maxChunkSec = 24, targetChunkSec = 20 } = {}) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return [{ index: 0, startSec: 0, endSec: 0 }];
  }
  if (durationSec <= maxChunkSec) {
    return [{ index: 0, startSec: 0, endSec: durationSec }];
  }

  const chunks = [];
  let cursor = 0;
  let index = 0;

  while (cursor < durationSec - 0.05) {
    const remaining = durationSec - cursor;
    if (remaining <= maxChunkSec) {
      chunks.push({ index, startSec: cursor, endSec: durationSec });
      break;
    }

    const minSplit = cursor + Math.min(8, targetChunkSec * 0.4);
    const maxSplit = cursor + maxChunkSec;
    const idealSplit = cursor + targetChunkSec;

    // Pick silence midpoint closest to idealSplit within [minSplit, maxSplit].
    let bestMid = null;
    let bestDistance = Infinity;

    for (const s of silences) {
      const candidate = s.mid;
      if (candidate >= minSplit && candidate <= maxSplit) {
        const dist = Math.abs(candidate - idealSplit);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestMid = candidate;
        }
      }
    }

    const nextEnd = bestMid !== null ? bestMid : maxSplit;
    chunks.push({ index, startSec: cursor, endSec: nextEnd });
    cursor = nextEnd;
    index += 1;
  }

  return chunks;
}

/**
 * Slice a WAV file into temporary chunk files according to chunkPlan.
 */
export async function sliceAudioChunks(wavPath, outDir, chunkPlan) {
  await fs.mkdir(outDir, { recursive: true });
  const results = [];

  for (const chunk of chunkPlan) {
    const chunkPath = path.join(outDir, `chunk_${String(chunk.index).padStart(4, '0')}.wav`);
    const duration = Math.max(0.05, chunk.endSec - chunk.startSec);

    await runFfmpeg([
      '-y',
      '-i',
      wavPath,
      '-ss',
      chunk.startSec.toFixed(3),
      '-t',
      duration.toFixed(3),
      '-c:a',
      'pcm_s16le',
      chunkPath,
    ]);

    results.push({ ...chunk, filePath: chunkPath });
  }

  return results;
}
