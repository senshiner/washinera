"use strict";

// Log kegagalan API publik satu baris per kejadian, supaya API yang mati
// gampang ketahuan dan diganti. Format konsisten:
// [timestamp] API GAGAL command=.instagramdl provider=zellrayy platform=Instagram host=zellrayy.com status=503 error="..."
// [timestamp] API FALLBACK command=.instagramdl platform=Instagram gagal=zellrayy berhasil=instagram-embed
// Hanya host yang dicatat, tidak pernah query (bisa berisi token/tautan pribadi).

const { AsyncLocalStorage } = require("node:async_hooks");

const context = new AsyncLocalStorage();

function withApiContext(command, run) {
  return context.run({ command: command || "-", failures: [] }, run);
}

function hostOf(value) {
  try {
    return new URL(String(value)).hostname;
  } catch {
    return "-";
  }
}

function statusOf(error, status) {
  if (status) return status;
  if (error?.status) return error.status;
  const match = String(error?.message || error || "").match(/\bHTTP (\d{3})\b|\((\d{3})\)/);
  return match ? match[1] || match[2] : "-";
}

function cleanMessage(error) {
  return String(error?.message || error || "gagal")
    .replace(/https?:\/\/[^\s"']+/gi, (url) => hostOf(url))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function logApiFailure({ provider = "-", platform = "-", url = "", host = "", status, error } = {}) {
  const store = context.getStore();
  if (store && provider !== "-") store.failures.push(provider);
  console.error(
    `[${new Date().toISOString()}] API GAGAL command=${store?.command || "-"} provider=${provider} platform=${platform} host=${host || hostOf(url)} status=${statusOf(error, status)} error="${cleanMessage(error)}"`,
  );
}

// Dicatat saat cadangan berhasil sesudah ada API yang gagal di command
// yang sama, supaya kelihatan API utama mati tapi tertolong cadangan.
function logApiFallback({ provider = "-", platform = "-" } = {}) {
  const store = context.getStore();
  const failed = [...new Set(store?.failures || [])].filter((name) => name !== provider);
  if (!failed.length) return;
  console.error(
    `[${new Date().toISOString()}] API FALLBACK command=${store?.command || "-"} platform=${platform} gagal=${failed.join(",")} berhasil=${provider}`,
  );
}

module.exports = { logApiFailure, logApiFallback, withApiContext };
