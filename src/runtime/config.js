"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = {
  botName: "washinera",
  phoneNumber: "",
  ownerNumbers: [],
  prefix: ".",
  allowSelfCommands: false,
  pairingCode: "",
  botPhotoUrl: "",
  downloaderCobaltApiUrl: "",
  downloaderCobaltApiKey: "",
  ytdlpPath: "yt-dlp",
};

function normalizePhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return digits.length >= 9 && digits.length <= 15 ? digits : "";
}

function normalizeHttpUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function loadConfig(file = path.join(__dirname, "..", "..", "config.json")) {
  if (!fs.existsSync(file)) return { ...DEFAULTS };

  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const pairingCode = String(parsed.pairingCode || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return {
    botName: String(parsed.botName || DEFAULTS.botName),
    phoneNumber: normalizePhone(parsed.phoneNumber),
    ownerNumbers: Array.isArray(parsed.ownerNumbers)
      ? parsed.ownerNumbers.map(normalizePhone).filter(Boolean)
      : [],
    prefix: String(parsed.prefix || DEFAULTS.prefix).slice(0, 3),
    allowSelfCommands: parsed.allowSelfCommands === true,
    pairingCode: /^[1-9A-HJ-NP-TV-Z]{8}$/.test(pairingCode) ? pairingCode : "",
    botPhotoUrl: normalizeHttpUrl(parsed.botPhotoUrl),
    downloaderCobaltApiUrl: normalizeHttpUrl(parsed.downloaderCobaltApiUrl),
    downloaderCobaltApiKey: String(parsed.downloaderCobaltApiKey || ""),
    ytdlpPath: String(parsed.ytdlpPath || DEFAULTS.ytdlpPath),
  };
}

module.exports = { loadConfig };
