/**
 * Format seconds into Premiere-Pro-compatible SRT timecode: HH:MM:SS,mmm
 */
export function formatSrtTime(totalSeconds) {
  const safeMs = Math.max(0, Math.round(totalSeconds * 1000));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1000);
  const millis = safeMs % 1000;

  return (
    String(hours).padStart(2, '0') +
    ':' +
    String(minutes).padStart(2, '0') +
    ':' +
    String(seconds).padStart(2, '0') +
    ',' +
    String(millis).padStart(3, '0')
  );
}

/**
 * Wrap a cue's words into at most `maxLines` balanced lines without exceeding `maxCharsPerLine` when possible.
 */
function wrapWords(words, maxCharsPerLine = 34, maxLines = 2) {
  const fullText = words.map((w) => w.text).join(' ').trim();
  if (maxLines <= 1 || fullText.length <= maxCharsPerLine || words.length <= 1) {
    return fullText;
  }

  // Split into two balanced lines around the midpoint character length.
  const targetMid = fullText.length / 2;
  let bestIdx = 1;
  let bestDiff = Infinity;
  let runningLen = 0;

  for (let i = 0; i < words.length - 1; i++) {
    runningLen += words[i].text.length + (i > 0 ? 1 : 0);
    const diff = Math.abs(runningLen - targetMid);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i + 1;
    }
  }

  const line1 = words.slice(0, bestIdx).map((w) => w.text).join(' ');
  const line2 = words.slice(bestIdx).map((w) => w.text).join(' ');
  return `${line1}\n${line2}`;
}

/**
 * Group word-level timestamps into precision subtitle cues.
 * Strictly splits on vocal pauses so subtitles never linger across silence.
 */
export function buildCuesFromWords(
  words,
  {
    pauseThresholdMs = 280,
    maxWordsPerCue = 5,
    maxCharsPerLine = 34,
    maxLines = 2,
    maxCueDurationSec = 3.5,
    minCueDurationMs = 180,
    offsetMs = 0,
  } = {}
) {
  if (!Array.isArray(words) || words.length === 0) return [];

  const pauseThresholdSec = pauseThresholdMs / 1000;
  const maxTotalChars = maxCharsPerLine * maxLines;
  const offsetSec = offsetMs / 1000;

  const rawGroups = [];
  let current = [];

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!word || !word.text) continue;

    if (current.length === 0) {
      current.push(word);
      continue;
    }

    const prev = current[current.length - 1];
    const first = current[0];
    const gapSec = word.start - prev.end;
    const projectedTextLen = current.map((w) => w.text).join(' ').length + 1 + word.text.length;
    const projectedDur = word.end - first.start;
    const prevEndsSentence = /[.!?]$/.test(prev.text);
    const prevHasPausePunct = /[,;:]$/.test(prev.text) && current.length >= 2;

    const shouldSplit =
      gapSec >= pauseThresholdSec ||
      current.length >= maxWordsPerCue ||
      projectedTextLen > maxTotalChars ||
      projectedDur > maxCueDurationSec ||
      prevEndsSentence ||
      prevHasPausePunct;

    if (shouldSplit) {
      rawGroups.push(current);
      current = [word];
    } else {
      current.push(word);
    }
  }

  if (current.length > 0) {
    rawGroups.push(current);
  }

  // Convert groups into timestamped cues with shift + overlap protection.
  const minDurSec = minCueDurationMs / 1000;
  const cues = rawGroups.map((group, idx) => {
    const start = Math.max(0, group[0].start + offsetSec);
    const rawEnd = Math.max(start + minDurSec, group[group.length - 1].end + offsetSec);
    return {
      id: idx + 1,
      start,
      end: rawEnd,
      text: wrapWords(group, maxCharsPerLine, maxLines),
    };
  });

  // Prevent overlaps so Premiere Pro never drops adjacent captions.
  const minGapSec = 0.01;
  for (let i = 0; i < cues.length - 1; i++) {
    const curr = cues[i];
    const next = cues[i + 1];
    if (curr.end > next.start - minGapSec) {
      curr.end = Math.max(curr.start + 0.04, next.start - minGapSec);
      if (curr.end > next.start) {
        next.start = curr.end;
      }
    }
  }

  return cues;
}

/**
 * Serialize cue objects into a Premiere-Pro-ready UTF-8 SRT string.
 */
export function serializeSrt(cues, { includeBom = true } = {}) {
  const blocks = cues.map((cue, idx) => {
    const startStr = formatSrtTime(cue.start);
    const endStr = formatSrtTime(Math.max(cue.start + 0.04, cue.end));
    return `${idx + 1}\r\n${startStr} --> ${endStr}\r\n${cue.text.trim()}`;
  });

  const body = blocks.join('\r\n\r\n') + (blocks.length > 0 ? '\r\n' : '');
  return includeBom ? `\uFEFF${body}` : body;
}
