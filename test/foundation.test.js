"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../src/lib/db");
const { createHandler } = require("../src/runtime/handler");
const { RateLimiter } = require("../src/runtime/rate_limit");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("../src/runtime/config");

function setup() {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
  };
  const config = {
    botName: "washinera",
    prefix: ".",
    ownerNumbers: ["6281111111111"],
  };
  return { db, sent, socket, handler: createHandler({ config, db }) };
}

function message(text, sender = "6282222222222@s.whatsapp.net") {
  return {
    key: { remoteJid: "120363000000000000@g.us", participant: sender },
    pushName: "Pengguna",
    message: { conversation: text },
  };
}

test("public command replies and records usage", async () => {
  const { db, sent, socket, handler } = setup();
  assert.equal(await handler(socket, message(".ping")), true);
  assert.match(sent[0].text, /ⓘ _Pong!/);
  assert.equal(db.stats().commands, 1);
  db.close();
});

test("owner command is hidden from public users", async () => {
  const { db, sent, socket, handler } = setup();
  assert.equal(await handler(socket, message(".status")), false);
  assert.equal(sent.length, 0);
  assert.equal(
    await handler(socket, message(".status", "6281111111111@s.whatsapp.net")),
    true,
  );
  assert.match(sent[0].text, /Status washinera/);
  db.close();
});

test("cooldown blocks repeated command with a clear wait reply", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".ping"));
  assert.equal(await handler(socket, message(".ping")), false);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /SEBENTAR/);
  assert.match(sent[1].text, /Coba lagi dalam \d+ detik/);
  // Peringatan hanya sekali per masa jeda, tidak spam.
  assert.equal(await handler(socket, message(".ping")), false);
  assert.equal(sent.length, 2);
  db.close();
});

test("play guidance does not burn the play cooldown", async () => {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
  };
  const commands = new Map([
    ["play", {
      name: "play",
      category: "maker",
      cooldownMs: 20_000,
      cooldownWhen: (args) => args.length > 0,
      progressReaction: (args) => (args.length ? "🎵" : ""),
      async run({ args }) {
        return { text: args.length ? "lagu" : "panduan", noOptions: true };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".play")), true);
  assert.equal(await handler(socket, message(".play about you")), true);
  assert.ok(sent.some((item) => item.react?.text === "🎵"));
  assert.ok(sent.some((item) => item.text === "lagu"));
  db.close();
});

test("command error replies with a failure card instead of silence", async () => {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
  };
  const commands = new Map([
    ["boom", {
      name: "boom",
      category: "maker",
      cooldownMs: 0,
      async run() {
        throw new Error("api mati");
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".boom")), true);
  assert.match(sent.at(-1).text, /GAGAL/);
  db.close();
});

test("rate limiter blocks command spam", () => {
  const limiter = new RateLimiter({ maxCommands: 2, blockMs: 30_000 });
  assert.equal(limiter.check("user", "a", 0, 1_000).allowed, true);
  assert.equal(limiter.check("user", "b", 0, 2_000).allowed, true);
  const blocked = limiter.check("user", "c", 0, 3_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.warn, true);
});

test("banned user cannot run commands", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".status", "6281111111111@s.whatsapp.net"));
  await handler(
    socket,
    message(".ban 6282222222222", "6281111111111@s.whatsapp.net"),
  );
  sent.length = 0;
  assert.equal(await handler(socket, message(".ping")), false);
  assert.equal(sent.length, 0);
  db.close();
});

function selfMessage(text, chatJid = "6281111111111@s.whatsapp.net") {
  return {
    key: { remoteJid: chatJid, fromMe: true },
    pushName: "Owner",
    message: { conversation: text },
  };
}

test("self commands are ignored by default", async () => {
  const { db, sent, socket, handler } = setup();
  assert.equal(await handler(socket, selfMessage(".ping")), false);
  assert.equal(sent.length, 0);
  db.close();
});

test("self commands work in owner self chat when enabled", async () => {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
  };
  const config = {
    botName: "washinera",
    prefix: ".",
    phoneNumber: "6281111111111",
    ownerNumbers: ["6283333333333"],
    allowSelfCommands: true,
  };
  const handler = createHandler({ config, db });
  assert.equal(await handler(socket, selfMessage(".ping")), true);
  assert.match(sent[0].text, /ⓘ _Pong!/);
  assert.equal(
    await handler(socket, selfMessage(".ping", "120363000000000000@g.us")),
    false,
  );
  db.close();
});

test("custom pairing code is normalized to eight characters", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "washinera-config-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ pairingCode: "wash-nera" }));
  assert.equal(loadConfig(file).pairingCode, "WASHNERA");

  fs.writeFileSync(file, JSON.stringify({ pairingCode: "wash-iner" }));
  assert.equal(loadConfig(file).pairingCode, "");

  fs.writeFileSync(file, JSON.stringify({ pairingCode: "washinera" }));
  assert.equal(loadConfig(file).pairingCode, "");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("example phone placeholders are ignored and local numbers are normalized", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "washinera-config-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      phoneNumber: "08xxxxxxxxxx",
      ownerNumbers: ["08xxxxxxxxxx", "081234567890"],
    }),
  );
  const config = loadConfig(file);
  assert.equal(config.phoneNumber, "");
  assert.deepEqual(config.ownerNumbers, ["6281234567890"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("play falls back to plain audio when voice note conversion fails", async () => {
  const db = openDatabase(":memory:");
  const sent = [];
  let relayed = 0;
  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    waUploadToServer: async () => { throw new Error("tidak boleh upload manual"); },
    async relayMessage() { relayed += 1; },
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      return { key: { id: "PLAYID" } };
    },
  };
  const commands = new Map([
    ["play", {
      name: "play",
      category: "maker",
      cooldownMs: 0,
      async run() {
        return { play: {
          buffer: Buffer.alloc(2048, 1),
          mimetype: "audio/mpeg",
          title: "About You",
          author: "The 1975",
          durationText: "5:27",
          thumbnail: "",
          sourceUrl: "https://www.youtube.com/watch?v=x",
        } };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".play about you")), true);
  assert.equal(relayed, 1);
  assert.equal(sent.length, 1);
  assert.ok(Buffer.isBuffer(sent[0].content.audio));
  assert.equal(sent[0].content.mimetype, "audio/mpeg");
  assert.equal(sent[0].content.ptt, undefined);
  assert.equal(sent[0].content.contextInfo, undefined);
  db.close();
});

test("play sends info card then opus voice note with waveform", async (t) => {
  const { execFile } = require("node:child_process");
  const { promisify } = require("node:util");
  let mp3;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "washinera-test-"));
    const file = path.join(dir, "tone.mp3");
    await promisify(execFile)("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:a", "libmp3lame", file,
    ], { timeout: 30_000 });
    mp3 = fs.readFileSync(file);
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    t.skip("ffmpeg tidak tersedia");
    return;
  }
  const db = openDatabase(":memory:");
  const sent = [];
  let relayed = 0;
  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    waUploadToServer: async () => { throw new Error("tidak boleh upload manual"); },
    async relayMessage() { relayed += 1; },
    async sendMessage(jid, content, options) {
      sent.push({ jid, content, options });
      return { key: { id: "VNID" } };
    },
  };
  const commands = new Map([
    ["play", {
      name: "play",
      category: "maker",
      cooldownMs: 0,
      async run() {
        return { play: {
          buffer: mp3,
          mimetype: "audio/mpeg",
          title: "Tone",
          author: "Tes",
          duration: 3,
          durationText: "0:03",
          thumbnail: "",
        } };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".play tone")), true);
  assert.equal(relayed, 1);
  assert.equal(sent.length, 1);
  const content = sent[0].content;
  assert.equal(content.mimetype, "audio/ogg; codecs=opus");
  assert.equal(content.ptt, true);
  assert.equal(content.seconds, 3);
  assert.ok(Buffer.isBuffer(content.waveform));
  assert.equal(content.waveform.length, 64);
  assert.equal(content.audio.subarray(0, 4).toString(), "OggS");
  assert.equal(content.contextInfo, undefined);
  db.close();
});

test("option card is not wrapped in viewOnce so it can be quoted", async () => {
  const db = openDatabase(":memory:");
  const relayed = [];
  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    waUploadToServer: async () => ({}),
    async relayMessage(jid, content) { relayed.push(content); },
    async sendMessage() { throw new Error("kartu harus relay interactive"); },
  };
  const commands = new Map([
    ["menu", {
      name: "menu",
      category: "main",
      cooldownMs: 0,
      async run() {
        return { text: "┏━ *MENU*\n┃ Halo\n┗━━━━━━━━━━", options: [".hunt"] };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".menu")), true);
  assert.equal(relayed.length, 1);
  assert.ok(!relayed[0].viewOnceMessage);
  assert.ok(relayed[0].interactiveMessage);
  db.close();
});

test("option rows display the raw command so every viewer sees .team", async () => {
  const db = openDatabase(":memory:");
  const relayed = [];
  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    async relayMessage(jid, content) { relayed.push(content); },
    async sendMessage() {},
  };
  const commands = new Map([
    ["box", {
      name: "box",
      category: "rpg",
      cooldownMs: 0,
      async run() {
        return {
          text: "┏━ *KOLEKSI*\n┃ Halo\n┗━━━━━━━━━━",
          options: [
            { id: ".team", title: "Team" },
            { id: ".team auto", title: "Team Auto" },
            ".sell pikachu",
          ],
        };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".box")), true);
  const buttons = relayed[0].interactiveMessage.nativeFlowMessage.buttons;
  const params = JSON.parse(buttons[0].buttonParamsJson);
  const rows = params.sections.flatMap((section) => section.rows);
  assert.deepEqual(rows.map((row) => row.title), [".team", ".team auto", ".sell pikachu"]);
  assert.deepEqual(rows.map((row) => row.id), [".team", ".team auto", ".sell pikachu"]);
  // Description ikut tampil sebagai baris kedua di balasan opsi, jadi
  // baris opsi tidak boleh membawanya.
  assert.deepEqual(rows.map((row) => row.description), [undefined, undefined, undefined]);
  db.close();
});

test("carousel card header is an uploaded photo compressed to 512px JPEG", async () => {
  const sharp = require("sharp");
  const image = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: "#336699" },
  }).png().toBuffer();
  const db = openDatabase(":memory:");
  const relayed = [];
  const uploads = [];
  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    waUploadToServer: async (filePath, options) => {
      uploads.push(options);
      return { mediaUrl: "https://example.invalid/photo", directPath: "/photo" };
    },
    async relayMessage(jid, content) { relayed.push(content); },
    async sendMessage() {},
  };
  const commands = new Map([
    ["box", {
      name: "box",
      category: "rpg",
      cooldownMs: 0,
      async run() {
        return {
          title: "KOLEKSI",
          text: "Koleksi",
          carousel: [{ title: "Zekrom", body: "HP 100", footer: "Legendaris", image }],
        };
      },
    }],
  ]);
  const handler = createHandler({
    config: { botName: "washinera", prefix: ".", ownerNumbers: [] },
    db,
    commands,
  });
  assert.equal(await handler(socket, message(".box")), true);
  const card = relayed[0].interactiveMessage.carouselMessage.cards[0];
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].mediaType, "image");
  assert.ok(card.header.imageMessage);
  assert.equal(card.header.locationMessage, undefined);
  assert.equal(card.header.imageMessage.mimetype, "image/jpeg");
  assert.equal(card.header.imageMessage.width, 512);
  assert.equal(card.header.imageMessage.height, 512);
  assert.ok(Number(card.header.imageMessage.fileLength) < image.length);
  db.close();
});
