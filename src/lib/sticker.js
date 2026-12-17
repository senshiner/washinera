"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const sharp = require("sharp");

const execFileAsync = promisify(execFile);

async function imageToSticker(buffer) {
  return sharp(buffer)
    .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();
}

async function textToSticker(text) {
  const clean = String(text).trim().slice(0, 80);
  if (!clean) throw new Error("Teks stiker kosong");
  const words = clean.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (`${line} ${word}`.trim().length > 16 && line) {
      lines.push(line);
      line = word;
    } else {
      line = `${line} ${word}`.trim();
    }
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, 5);
  const startY = 256 - ((shown.length - 1) * 34);
  const tspans = shown
    .map((value, index) => `<tspan x="256" y="${startY + index * 68}">${escapeXml(value)}</tspan>`)
    .join("");
  const svg = `<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg">
    <rect width="512" height="512" rx="48" fill="#ffffff"/>
    <text text-anchor="middle" font-family="Arial, sans-serif" font-size="52" font-weight="700" fill="#111111">${tspans}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).webp({ quality: 90 }).toBuffer();
}

// Gaya Brat (Charli XCX): Arial/Arial Narrow huruf kecil, teks besar
// memenuhi bidang, tiap baris di-stretch rata kiri-kanan (justified),
// letter-spacing rapat, blur ringan khas resolusi rendah.
function bratLines(clean) {
  const words = clean.split(/\s+/);
  const count = Math.max(1, Math.min(7, words.length, Math.round(Math.sqrt(clean.length / 5))));
  if (count === 1) return [clean];
  let best = null;
  const walk = (index, lines) => {
    if (lines.length === count - 1) {
      const all = [...lines, words.slice(index).join(" ")];
      const score = Math.max(...all.map((line) => line.length));
      if (!best || score < best.score) best = { all, score };
      return;
    }
    for (let next = index + 1; next <= words.length - (count - lines.length - 1); next += 1) {
      walk(next, [...lines, words.slice(index, next).join(" ")]);
    }
  };
  walk(0, []);
  return best.all;
}

async function bratToSticker(text) {
  const clean = String(text).trim().toLowerCase().slice(0, 120);
  if (!clean) throw new Error("Teks brat kosong");

  const lines = bratLines(clean);
  const width = 440;
  const lineHeight = Math.min(150, Math.floor(width / lines.length));
  const parts = [];
  for (const line of lines) {
    const svg = `<svg width="2400" height="260" xmlns="http://www.w3.org/2000/svg"><text x="10" y="200" font-family="Arial Narrow, Liberation Sans, Arial, sans-serif" font-size="200" letter-spacing="-6" fill="#000000">${escapeXml(line)}</text></svg>`;
    const trimmed = await sharp(Buffer.from(svg)).trim().png().toBuffer();
    parts.push(await sharp(trimmed).resize(width, lineHeight, { fit: "fill" }).png().toBuffer());
  }
  const top = Math.round(256 - (lineHeight * lines.length) / 2);
  return sharp({ create: { width: 512, height: 512, channels: 3, background: "#ffffff" } })
    .composite(parts.map((input, index) => ({ input, left: 36, top: top + index * lineHeight })))
    .blur(1.4)
    .webp({ quality: 88 })
    .toBuffer();
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function videoToSticker(buffer) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "washinera-sticker-"));
  const input = path.join(dir, "input");
  const output = path.join(dir, "sticker.webp");
  try {
    await fs.writeFile(input, buffer);
    await execFileAsync("ffmpeg", [
      "-y", "-i", input, "-t", "6",
      "-vf", "fps=12,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000",
      "-loop", "0", "-an", "-c:v", "libwebp", "-quality", "70", output,
    ], { timeout: 60_000 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function videoToAudio(buffer) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "washinera-audio-"));
  const input = path.join(dir, "input");
  const output = path.join(dir, "audio.ogg");
  try {
    await fs.writeFile(input, buffer);
    await execFileAsync("ffmpeg", [
      "-y", "-i", input, "-vn", "-c:a", "libopus", "-b:a", "64k", output,
    ], { timeout: 60_000 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function stickerToImage(buffer) {
  return sharp(buffer).png().toBuffer();
}

async function stickerToVideo(buffer) {
  const meta = await sharp(buffer, { animated: true }).metadata();
  const pages = meta.pages || 1;
  const delays = meta.delay && meta.delay.length ? meta.delay : [100];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "washinera-tovideo-"));
  const output = path.join(dir, "video.mp4");
  try {
    const list = [];
    for (let i = 0; i < pages; i += 1) {
      const frame = path.join(dir, `frame-${i}.png`);
      await sharp(buffer, { page: i }).png().toFile(frame);
      list.push(`file '${frame}'`, `duration ${(delays[i] || delays[delays.length - 1] || 100) / 1000}`);
    }
    list.push(`file '${path.join(dir, `frame-${pages - 1}.png`)}'`);
    const listPath = path.join(dir, "frames.txt");
    await fs.writeFile(listPath, list.join(String.fromCharCode(10)));
    await execFileAsync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", listPath,
      "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
      "-c:v", "libx264", "-movflags", "+faststart", "-an", output,
    ], { timeout: 60_000 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = {
  videoToAudio,
  imageToSticker,
  textToSticker,
  bratToSticker,
  videoToSticker,
  stickerToImage,
  stickerToVideo,
};
