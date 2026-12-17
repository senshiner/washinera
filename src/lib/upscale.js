"use strict";

// HD-kan foto pola bot WA (Kashiwada .hd/.remini -> /tools/upscale):
// utama API publik ZellRayy yang menerima upload file langsung, jadi foto
// user tidak perlu diunggah ke hosting publik. Cadangan terakhir upscale
// lokal sharp supaya command tetap membalas saat API mati.

const sharp = require("sharp");
const { logApiFailure, logApiFallback } = require("./api_log");

const ZELLRAYY_UPSCALE = "https://zellrayy.com/tools/upscale";
const MAX_INPUT_SIDE = 1280;
const MAX_INPUT_BYTES = 10 * 1024 * 1024;

async function prepareInput(buffer) {
  const metadata = await sharp(buffer).metadata();
  if (!metadata.width || !metadata.height) throw new Error("File bukan gambar yang valid.");
  const longSide = Math.max(metadata.width, metadata.height);
  if (longSide <= MAX_INPUT_SIDE && buffer.length <= MAX_INPUT_BYTES
    && ["jpeg", "png", "webp"].includes(metadata.format)) {
    return { buffer, width: metadata.width, height: metadata.height, format: metadata.format };
  }
  const resized = await sharp(buffer)
    .rotate()
    .resize(MAX_INPUT_SIDE, MAX_INPUT_SIDE, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: resized.data,
    width: resized.info.width,
    height: resized.info.height,
    format: "jpeg",
  };
}

async function zellrayyUpscale(input, fetchImpl) {
  const form = new FormData();
  form.append("file", new Blob([input.buffer], { type: `image/${input.format}` }), `foto.${input.format === "jpeg" ? "jpg" : input.format}`);
  form.append("scale", "2");
  const response = await fetchImpl(ZELLRAYY_UPSCALE, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const error = new Error(`API upscale menolak permintaan (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const metadata = await sharp(buffer).metadata().catch(() => null);
  if (!metadata?.width || metadata.width <= input.width) {
    throw new Error("API upscale membalas gambar yang tidak lebih besar.");
  }
  return {
    buffer,
    mimetype: `image/${metadata.format === "jpeg" ? "jpeg" : metadata.format}`,
    width: metadata.width,
    height: metadata.height,
    provider: "zellrayy",
  };
}

async function localUpscale(input) {
  const { data, info } = await sharp(input.buffer)
    .resize(input.width * 2, input.height * 2, { kernel: "lanczos3" })
    .sharpen({ sigma: 1.2 })
    .jpeg({ quality: 92 })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    mimetype: "image/jpeg",
    width: info.width,
    height: info.height,
    provider: "sharp-lokal",
  };
}

async function enhanceImage(buffer, { fetchImpl = fetch } = {}) {
  const input = await prepareInput(buffer);
  try {
    const result = await zellrayyUpscale(input, fetchImpl);
    return { ...result, inputWidth: input.width, inputHeight: input.height };
  } catch (error) {
    logApiFailure({
      provider: "zellrayy",
      platform: "Foto",
      url: ZELLRAYY_UPSCALE,
      error,
    });
    const result = await localUpscale(input);
    logApiFallback({ provider: result.provider, platform: "Foto" });
    return { ...result, inputWidth: input.width, inputHeight: input.height };
  }
}

module.exports = { enhanceImage };
