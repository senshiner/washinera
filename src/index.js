"use strict";

const path = require("node:path");
const pino = require("pino");
const qrcode = require("qrcode-terminal");
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
} = require("@whiskeysockets/baileys");
const { loadConfig } = require("./runtime/config");
const { openDatabase } = require("./lib/db");
const { createHandler } = require("./runtime/handler");
const { rememberContacts } = require("./lib/profile_photos");
const { logApiFailure, withApiContext } = require("./lib/api_log");

const config = loadConfig();
const db = openDatabase();
const logger = pino({ level: "silent" });
const timestamp = () => new Date().toISOString();
const log = (...args) => console.log(`[${timestamp()}]`, ...args);
const logError = (...args) => console.error(`[${timestamp()}]`, ...args);
const { createCommands } = require("./commands/index");
const handleMessage = createHandler({
  config,
  db,
  commands: createCommands({
    config,
    db,
    downloadMedia: (message) => downloadMediaMessage(message, "buffer", {}, { logger }),
  }),
});
let pairingRequested = false;
let healthFailures = 0;
setInterval(async () => {
  try {
    const response = await fetch("https://pokeapi.co/api/v2/pokemon/25", {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    healthFailures = 0;
  } catch (error) {
    healthFailures += 1;
    withApiContext("health-check", () => logApiFailure({
      provider: "pokeapi", platform: "Pokémon",
      url: "https://pokeapi.co/api/v2/pokemon/25", error,
    }));
    logError(`Health-check keluar gagal (${healthFailures}/3):`, error.message);
    if (healthFailures >= 3) {
      logError("Restart untuk kredensial proxy segar.");
      process.exit(1);
    }
  }
}, 5 * 60 * 1000).unref();
let reconnectDelayMs = 3000;

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(
    path.join(__dirname, "..", "auth"),
  );

  const socket = makeWASocket({
    auth: state,
    logger,
    browser: [config.botName, "Chrome", "1.0.0"],
  });

  socket.ev.on("creds.update", saveCreds);
  socket.ev.on("contacts.upsert", rememberContacts);
  socket.ev.on("contacts.update", rememberContacts);

  // Bukti receipt pesan sendiri (terkirim/dibaca) tanpa mencatat nomor.
  socket.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates) {
      if (key?.fromMe && update?.status) {
        log(`Receipt pesan ${key.id}: status ${update.status}`);
      }
    }
  });

  socket.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const message of messages) {
      try {
        if (!message.key?.fromMe && message.key?.remoteJid !== "status@broadcast") {
          await socket.readMessages([message.key]).catch(() => {});
        }
        await handleMessage(socket, message);
      } catch (error) {
        logError("Gagal menangani pesan:", error.message);
      }
    }
  });

  socket.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && !config.phoneNumber) {
      log("Pindai QR ini melalui WhatsApp > Perangkat Tertaut:");
      qrcode.generate(qr, { small: true });
    }

    if (
      config.phoneNumber &&
      !socket.authState.creds.registered &&
      !pairingRequested
    ) {
      pairingRequested = true;
      try {
        const code = await socket.requestPairingCode(
          config.phoneNumber,
          config.pairingCode || undefined,
        );
        log(`Kode pairing ${config.botName}: ${code}`);
      } catch (error) {
        pairingRequested = false;
        logError("Gagal meminta kode pairing:", error.message);
      }
    }

    if (connection === "open") {
      pairingRequested = false;
      reconnectDelayMs = 3000;
      log(`${config.botName} terhubung ke WhatsApp.`);
    }

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      if (loggedOut) {
        log("Sesi keluar. Hapus folder auth, lalu jalankan lagi.");
        return;
      }

      log(`Koneksi terputus (${statusCode || "tanpa kode"}), menyambung ulang...`);
      setTimeout(() => {
        start().catch((error) => {
          logError("Gagal menyambung ulang:", error.message);
        });
      }, reconnectDelayMs);
      reconnectDelayMs = Math.min(reconnectDelayMs * 2, 60_000);
    }
  });

  return socket;
}

start().catch((error) => {
  logError(`Gagal menjalankan ${config.botName}:`, error.message);
  process.exitCode = 1;
});
