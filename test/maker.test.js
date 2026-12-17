"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { openDatabase } = require("../src/lib/db");
const { createCommands } = require("../src/commands/index");
const { createHandler } = require("../src/runtime/handler");
const { bratToSticker } = require("../src/lib/sticker");
const { downloadMusicBuffer, resolveDownloader, validatePublicUrl } = require("../src/lib/downloader");
const { withApiContext } = require("../src/lib/api_log");

function setup(configOverrides = {}, fetchImpl = fetch) {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
    async profilePictureUrl() {
      return "https://example.com/pp-user.jpg";
    },
  };
  const config = {
    botName: "washinera",
    prefix: ".",
    ownerNumbers: [],
    ...configOverrides,
  };
  const commands = createCommands({ config, db, fetchImpl });
  return { db, sent, socket, commands, handler: createHandler({ config, db, commands }) };
}

function message(text) {
  return {
    key: {
      remoteJid: "120363000000000000@g.us",
      participant: "6282222222222@s.whatsapp.net",
    },
    pushName: "Pengguna",
    message: { conversation: text },
  };
}

test("menu card uses bot photo and Maker category", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".menu"));
  assert.ok(Buffer.isBuffer(sent.at(-1).interactive.header.image));
  assert.doesNotMatch(sent.at(-1).interactive.body, /MAKER|MAIN|\.ping/);
  assert.match(sent.at(-1).interactive.body, /@6282222222222 〔User〕/);
  assert.deepEqual(sent.at(-1).mentions, ["6282222222222@s.whatsapp.net"]);
  assert.match(sent.at(-1).interactive.body, /Lv\.1 ▱▱▱▱▱▱ 0\/100 XP/);
  assert.match(sent.at(-1).interactive.body, /Koin \*0\* · Pokémon \*0\*/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /› \./);
  // Balasan opsi harus persis command original satu baris, tanpa label.
  assert.match(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.donate/);
  assert.doesNotMatch(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /Donate|description/);
  assert.match(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.game\\"/);
  assert.match(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.maker\\"/);
  assert.doesNotMatch(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.menu (game|maker|owner)/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /\.brat|\.tiktokdl|\.hunt/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /RPG idle|Brat maker|Downloader medsos/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /\*STIKER\*/);
  db.close();
});

test("menu card falls back to bot photo URL without WhatsApp PP", async () => {
  const { db, sent, socket, handler } = setup({
    botPhotoUrl: "https://example.com/washinera.jpg",
  });
  socket.profilePictureUrl = async () => "";
  await handler(socket, message(".menu"));
  assert.ok(sent.at(-1).interactive.header.image.url);
  db.close();
});

test("brat maker returns a square webp sticker on white", async () => {
  const sticker = await bratToSticker("halo dunia ini brat");
  const metadata = await sharp(sticker).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 512);
  const { data } = await sharp(sticker).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 245 && data[1] > 245 && data[2] > 245, "latar brat harus putih");
});

test("downloader resolves TikTok through wrapper and sends video", async () => {
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.startsWith("https://www.tikwm.com/api/")) {
      return Response.json({
        code: 0,
        data: {
          title: `Video contoh ${"panjang ".repeat(30)}#Archery #Archerylife`,
          author: { unique_id: "pembuat" },
          hdplay: "https://cdn.example.com/video.mp4",
        },
      });
    }
    return new Response(Buffer.from("video"), {
      headers: { "content-type": "video/mp4" },
    });
  };
  const { db, sent, socket, handler } = setup({}, fetchImpl);
  await handler(socket, message(".downloader https://www.tiktok.com/@pembuat/video/123"));
  assert.equal(sent.at(-1).video.toString(), "video");
  assert.match(sent.at(-1).caption, /\*TIKTOK DOWNLOADER\*/);
  assert.match(sent.at(-1).caption, /> Judul • Video contoh/);
  assert.match(sent.at(-1).caption, /> Dari • @pembuat/);
  assert.match(sent.at(-1).caption, /> Ukuran •/);
  assert.doesNotMatch(sent.at(-1).caption, /#Archery/);
  assert.ok(sent.at(-1).caption.length < 300);
  db.close();
});

test("downloader parses Instagram embed media", async () => {
  const media = {
    is_video: true,
    video_url: "https://cdn.example.com/reel.mp4",
    display_url: "https://cdn.example.com/reel.jpg",
    owner: { username: "pembuat" },
    edge_media_to_caption: { edges: [{ node: { text: "Reel contoh" } }] },
  };
  const html = `<script>{"gql_data":{"shortcode_media":${JSON.stringify(media)}}}</script>`;
  const fetchImpl = async () => new Response(html, {
    headers: { "content-type": "text/html" },
  });
  const result = await resolveDownloader("https://www.instagram.com/reel/ABC123/", { fetchImpl });
  assert.equal(result.platform, "Instagram");
  assert.equal(result.items[0].type, "video");
  assert.equal(result.author, "pembuat");
});

test("downloader rejects private URLs", () => {
  assert.throws(() => validatePublicUrl("http://127.0.0.1/admin"), /privat/);
  assert.throws(() => validatePublicUrl("http://192.168.1.1/admin"), /privat/);
});


test("commands use nirwabot-style aliases", () => {
  const { db, commands } = setup();
  const expected = {
    p: "ping",
    allmenu: "menu",
    claim: "daily",
    me: "profile",
    peringkat: "leaderboard",
    s: "sticker",
    ttdl: "tiktokdl",
    tiktokdownload: "tiktokdl",
    ytdl: "youtubedl",
    youtubedownload: "youtubedl",
    ytmp3: "youtubeaudio",
    ytmp4: "youtubevideo",
    fbdl: "facebookdl",
    facebookdownload: "facebookdl",
    igdl: "instagramdl",
    instagramdownload: "instagramdl",
    xdl: "xdl",
    twitterdl: "xdl",
    pindl: "pinterestdl",
    banuser: "ban",
    unbanuser: "unban",
    slots: "slots",
  };
  for (const [alias, name] of Object.entries(expected)) {
    assert.equal(commands.get(alias)?.name, name, alias);
  }
  db.close();
});

test("platform downloader rejects links from another platform", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".ttdl https://www.instagram.com/reel/ABC123/"));
  assert.match(sent.at(-1).text, /khusus tautan\n┃ TikTok/);
  db.close();
});

test("music download rejects oversized and invalid audio", async () => {
  const chunk = new Uint8Array(9 * 1024 * 1024);
  const oversized = async () => new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    }),
    { status: 200 },
  );
  await assert.rejects(
    downloadMusicBuffer("https://cdn.example.com/lagu.mp3", oversized),
    /terlalu besar/,
  );
  const tiny = async () => new Response(Buffer.from("bukan audio"), { status: 200 });
  await assert.rejects(
    downloadMusicBuffer("https://cdn.example.com/lagu.mp3", tiny),
    /tidak valid/,
  );
  const ok = async () => new Response(Buffer.alloc(20_000, 1), { status: 200 });
  const buffer = await downloadMusicBuffer("https://cdn.example.com/lagu.mp3", ok);
  assert.equal(buffer.length, 20_000);
});

test("api failure and fallback are logged without query strings", async () => {
  const media = {
    is_video: true,
    video_url: "https://cdn.example.com/reel.mp4",
    owner: { username: "pembuat" },
    edge_media_to_caption: { edges: [{ node: { text: "Reel contoh" } }] },
  };
  const html = `<script>{"gql_data":{"shortcode_media":${JSON.stringify(media)}}}</script>`;
  const fetchImpl = async (url) => {
    if (String(url).startsWith("https://zellrayy.com/")) {
      return new Response("mati", { status: 503 });
    }
    return new Response(html, { headers: { "content-type": "text/html" } });
  };
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const result = await withApiContext(".instagramdl", () =>
      resolveDownloader("https://www.instagram.com/reel/ABC123/?token=rahasia", { fetchImpl }));
    assert.equal(result.platform, "Instagram");
  } finally {
    console.error = original;
  }
  assert.match(lines.join("\n"), /API GAGAL command=\.instagramdl provider=zellrayy platform=Instagram host=zellrayy\.com status=503/);
  assert.match(lines.join("\n"), /API FALLBACK command=\.instagramdl platform=Instagram gagal=zellrayy berhasil=instagram-embed/);
  assert.doesNotMatch(lines.join("\n"), /rahasia|token=/);
});

test("hd guide without photo and remini alias", async () => {
  const { db, sent, socket, commands, handler } = setup();
  assert.equal(commands.get("remini")?.name, "hd");
  await handler(socket, message(".hd"));
  assert.match(sent.at(-1).text, /HD FOTO/);
  assert.match(sent.at(-1).text, /Contoh: balas foto \.hd/);
  assert.equal(sent.at(-1).interactive, undefined);
  await handler(socket, message(".maker"));
  assert.match(sent.at(-1).interactive.body, /› HD/);
  assert.match(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.hd\\"/);
  db.close();
});

test("hd upscale falls back to local sharp and logs api failure", async () => {
  const { enhanceImage } = require("../src/lib/upscale");
  const input = await sharp({
    create: { width: 120, height: 90, channels: 3, background: { r: 90, g: 120, b: 160 } },
  }).jpeg().toBuffer();
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  let result;
  try {
    result = await withApiContext(".hd", () => enhanceImage(input, {
      fetchImpl: async () => new Response("mati", { status: 503 }),
    }));
  } finally {
    console.error = original;
  }
  assert.equal(result.provider, "sharp-lokal");
  assert.equal(result.width, 240);
  assert.equal(result.height, 180);
  assert.match(lines.join("\n"), /API GAGAL command=\.hd provider=zellrayy platform=Foto host=zellrayy\.com status=503/);
  assert.match(lines.join("\n"), /API FALLBACK command=\.hd platform=Foto gagal=zellrayy berhasil=sharp-lokal/);
});
