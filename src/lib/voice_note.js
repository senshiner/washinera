"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

// Batas voice note .play: di atas ini kirim audio polos seperti semula.
// 64 kbps mono untuk lagu 10 menit sekitar 4,8 MB, jadi 16 MB longgar.
const MAX_VOICE_NOTE_BYTES = 16 * 1024 * 1024;
const WAVEFORM_SAMPLES = 64;

// Waveform WhatsApp: 64 nilai amplitudo 0-100 dari PCM mono 16-bit.
function waveformFromPcm(pcm) {
  const totalSamples = Math.floor(pcm.length / 2);
  const waveform = Buffer.alloc(WAVEFORM_SAMPLES);
  if (!totalSamples) return waveform;
  const bucket = Math.max(1, Math.floor(totalSamples / WAVEFORM_SAMPLES));
  const levels = [];
  let peak = 0;
  for (let index = 0; index < WAVEFORM_SAMPLES; index += 1) {
    const start = index * bucket;
    const end = Math.min(totalSamples, start + bucket);
    let sum = 0;
    for (let sample = start; sample < end; sample += 1) {
      const value = pcm.readInt16LE(sample * 2) / 32768;
      sum += value * value;
    }
    const rms = end > start ? Math.sqrt(sum / (end - start)) : 0;
    levels.push(rms);
    if (rms > peak) peak = rms;
  }
  for (let index = 0; index < WAVEFORM_SAMPLES; index += 1) {
    waveform[index] = peak > 0 ? Math.round((levels[index] / peak) * 100) : 0;
  }
  return waveform;
}

// Pola Kashiwada-MultiDevice play.js: lagu dikonversi ke Opus OGG mono
// lalu dikirim sebagai voice note (ptt). Voice message selalu diunduh
// otomatis klien WA, jadi tidak ada tombol unduh manual seperti file
// audio biasa. Melempar error bila konversi gagal atau hasil terlalu
// besar; pemanggil fallback ke audio polos.
async function toVoiceNote(buffer, { timeoutMs = 60_000 } = {}) {
  if (!buffer?.length || buffer.length > MAX_VOICE_NOTE_BYTES) {
    throw new Error("File lagu terlalu besar untuk voice note");
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "washinera-voicenote-"));
  const input = path.join(dir, "input");
  const output = path.join(dir, "voice.ogg");
  const pcmPath = path.join(dir, "voice.pcm");
  try {
    await fs.writeFile(input, buffer);
    await execFileAsync("ffmpeg", [
      "-y", "-i", input, "-vn",
      "-ac", "1", "-ar", "48000",
      "-c:a", "libopus", "-b:a", "64k", "-application", "audio",
      output,
    ], { timeout: timeoutMs });
    const voice = await fs.readFile(output);
    if (voice.length < 1_000 || voice.length > MAX_VOICE_NOTE_BYTES) {
      throw new Error("Hasil konversi voice note tidak valid");
    }
    // PCM 8 kHz cukup untuk waveform dan hitung durasi.
    await execFileAsync("ffmpeg", [
      "-y", "-i", output, "-ac", "1", "-ar", "8000",
      "-f", "s16le", pcmPath,
    ], { timeout: timeoutMs });
    const pcm = await fs.readFile(pcmPath);
    const seconds = Math.max(1, Math.round(pcm.length / 2 / 8000));
    return { buffer: voice, waveform: waveformFromPcm(pcm), seconds };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { toVoiceNote, waveformFromPcm, MAX_VOICE_NOTE_BYTES };
