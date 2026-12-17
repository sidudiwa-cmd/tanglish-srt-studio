# Tanglish SRT Studio

Zero-mismatch Tanglish audio/video to `.srt` generator built for Adobe Premiere Pro workflows.

## Features
- **Tanglish-first Cloud STT:**
  - **Sarvam AI (`saaras:v4`)** — `translit` (Romanized Tanglish) and `codemix` (Tamil + English script) with word-level timestamps (`timestamp_granularity=word`), auto-chunked at natural pauses.
  - **ElevenLabs (`scribe_v2`)** — Strong on noisy live mic shoot audio and long files in one pass.
  - **Groq (`whisper-large-v3`)** — Fast multilingual fallback with word timestamps.
- **Live Shoot Noise Cleanup (Zero Drift):** FFmpeg (`ffmpeg-static`) attenuates mic rumble, wind, and room noise before transcription without trimming silence or shifting timestamps.
- **Pause-Locked SRT Builder:** Splits captions strictly when the speaker pauses so subtitles never linger across silence, prevents cue overlaps, and exports UTF-8 `.srt` with BOM for Premiere Pro.
- **Live Waveform & Cue Editor:** Audition any subtitle line against the uploaded audio, adjust pause sensitivity/offset in real time without re-calling the API, and edit text/timecodes inline.

## Quick Start
```bash
npm install
npm start
```
Then open `http://localhost:3456` in your browser.
